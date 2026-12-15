//! Jiraffe: a system-tray utility that alerts you only when Atlassian items need attention.
//! Cross-platform (macOS now, Windows later) via tao + tray-icon + notify-rust.

use serde::Deserialize;
use std::collections::HashSet;
use std::time::Duration;
use tao::event_loop::{ControlFlow, EventLoopBuilder};
use tray_icon::menu::{Menu, MenuEvent, MenuItem, PredefinedMenuItem, Submenu};
use tray_icon::{Icon, TrayIconBuilder};

#[derive(Deserialize, Clone)]
struct Config {
    site_url: String,
    feed_url: String,
    secret: String,
    account_id: String,
    #[serde(default = "default_poll")]
    poll_seconds: u64,
}
fn default_poll() -> u64 { 120 }

#[derive(Deserialize, Clone, Debug)]
struct Item { id: String, reason: String, key: String, summary: String }

#[derive(Deserialize)]
struct Feed { items: Vec<Item> }

enum UserEvent { Items(Vec<Item>), Error(String), Menu(MenuEvent) }

fn config_path() -> std::path::PathBuf {
    dirs::config_dir().expect("no config dir").join("jiraffe").join("config.toml")
}

fn load_config() -> Result<Config, String> {
    let p = config_path();
    let s = std::fs::read_to_string(&p).map_err(|e| format!("read {}: {e}", p.display()))?;
    toml::from_str(&s).map_err(|e| format!("parse {}: {e}", p.display()))
}

fn fetch(cfg: &Config) -> Result<Vec<Item>, String> {
    let resp = ureq::get(&cfg.feed_url)
        .set("x-jiraffe-secret", &cfg.secret)
        .set("x-jiraffe-account", &cfg.account_id)
        .timeout(Duration::from_secs(30))
        .call()
        .map_err(|e| e.to_string())?;
    resp.into_json::<Feed>().map(|f| f.items).map_err(|e| e.to_string())
}

fn icon(alert: bool) -> Icon {
    // Simple generated 32x32 dot: grey when quiet, orange when attention needed.
    let (r, g, b) = if alert { (240, 120, 20) } else { (140, 140, 140) };
    let n = 32u32;
    let mut px = Vec::with_capacity((n * n * 4) as usize);
    for y in 0..n {
        for x in 0..n {
            let (dx, dy) = (x as i32 - 16, y as i32 - 16);
            let a = if dx * dx + dy * dy <= 13 * 13 { 255 } else { 0 };
            px.extend_from_slice(&[r, g, b, a]);
        }
    }
    Icon::from_rgba(px, n, n).unwrap()
}

fn main() {
    let cfg = match load_config() {
        Ok(c) => c,
        Err(e) => {
            eprintln!("{e}\nSee tray/config.example.toml");
            std::process::exit(1);
        }
    };

    let event_loop = EventLoopBuilder::<UserEvent>::with_user_event().build();
    #[cfg(target_os = "macos")]
    {
        use tao::platform::macos::{ActivationPolicy, EventLoopExtMacOS};
        let mut el = event_loop;
        el.set_activation_policy(ActivationPolicy::Accessory); // no Dock icon
        run(el, cfg);
    }
    #[cfg(not(target_os = "macos"))]
    run(event_loop, cfg);
}

fn run(event_loop: tao::event_loop::EventLoop<UserEvent>, cfg: Config) {
    let proxy = event_loop.create_proxy();
    MenuEvent::set_event_handler(Some({
        let p = proxy.clone();
        move |e| { let _ = p.send_event(UserEvent::Menu(e)); }
    }));

    // Poller thread.
    {
        let cfg = cfg.clone();
        let p = proxy.clone();
        std::thread::spawn(move || loop {
            let ev = match fetch(&cfg) { Ok(i) => UserEvent::Items(i), Err(e) => UserEvent::Error(e) };
            if p.send_event(ev).is_err() { break; }
            std::thread::sleep(Duration::from_secs(cfg.poll_seconds.max(30)));
        });
    }

    let mut tray = None;
    let mut seen: HashSet<String> = HashSet::new();
    let mut first = true;
    let mut links: Vec<(tray_icon::menu::MenuId, String)> = vec![];
    let quit = MenuItem::new("Quit Jiraffe", true, None);
    let quit_id = quit.id().clone();

    event_loop.run(move |event, _, control_flow| {
        *control_flow = ControlFlow::Wait;
        match event {
            tao::event::Event::NewEvents(tao::event::StartCause::Init) => {
                let menu = Menu::new();
                let _ = menu.append_items(&[&MenuItem::new("Checking…", false, None), &PredefinedMenuItem::separator(), &quit]);
                tray = Some(TrayIconBuilder::new().with_menu(Box::new(menu)).with_icon(icon(false))
                    .with_tooltip("Jiraffe").build().expect("tray"));
            }
            tao::event::Event::UserEvent(UserEvent::Items(items)) => {
                // Notify only for items not seen before (skip the initial batch flood: summarise it).
                let fresh: Vec<&Item> = items.iter().filter(|i| !seen.contains(&i.id)).collect();
                if first && !fresh.is_empty() {
                    notify("Jiraffe", &format!("{} item(s) need your attention", fresh.len()));
                } else {
                    for i in &fresh { notify(&format!("{} · {}", i.reason, i.key), &i.summary); }
                }
                first = false;
                seen = items.iter().map(|i| i.id.clone()).collect();

                let menu = Menu::new();
                links.clear();
                if items.is_empty() {
                    let _ = menu.append(&MenuItem::new("All clear ✓", false, None));
                } else {
                    let mut groups: Vec<(String, Submenu)> = vec![];
                    for i in &items {
                        let mi = MenuItem::new(format!("{}  {}", i.key, truncate(&i.summary, 60)), true, None);
                        links.push((mi.id().clone(), format!("{}/browse/{}", cfg.site_url.trim_end_matches('/'), i.key)));
                        match groups.iter().find(|(r, _)| r == &i.reason) {
                            Some((_, s)) => { let _ = s.append(&mi); }
                            None => { let s = Submenu::new(&i.reason, true); let _ = s.append(&mi); groups.push((i.reason.clone(), s)); }
                        }
                    }
                    for (r, s) in &groups {
                        let n = items.iter().filter(|i| &i.reason == r).count();
                        s.set_text(format!("{r} ({n})"));
                        let _ = menu.append(s);
                    }
                }
                let _ = menu.append_items(&[&PredefinedMenuItem::separator(), &quit]);
                if let Some(t) = &tray {
                    t.set_menu(Some(Box::new(menu)));
                    let _ = t.set_icon(Some(icon(!items.is_empty())));
                    let _ = t.set_tooltip(Some(format!("Jiraffe: {} item(s)", items.len())));
                }
            }
            tao::event::Event::UserEvent(UserEvent::Error(e)) => {
                eprintln!("fetch failed: {e}");
                if let Some(t) = &tray { let _ = t.set_tooltip(Some(format!("Jiraffe: error: {e}"))); }
            }
            tao::event::Event::UserEvent(UserEvent::Menu(e)) => {
                if e.id == quit_id { *control_flow = ControlFlow::Exit; }
                else if let Some((_, url)) = links.iter().find(|(id, _)| *id == e.id) { let _ = open::that(url); }
            }
            _ => {}
        }
    });
}

fn notify(title: &str, body: &str) {
    let _ = notify_rust::Notification::new().summary(title).body(body).show();
}

fn truncate(s: &str, n: usize) -> String {
    if s.chars().count() <= n { s.to_string() } else { s.chars().take(n).collect::<String>() + "…" }
}
