//! Jiraffe: a system-tray utility that alerts you only when Atlassian items need attention.
//! Cross-platform (macOS now, Windows later) via tao + tray-icon + notify-rust.
//!
//! Sign-in: "Sign in" opens Jira in the browser, where the user logs in the usual way and
//! approves a short code. Meanwhile the tray polls the Forge app and receives a per-device
//! token, stored in the OS keychain (macOS Keychain / Windows Credential Manager).

use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::sync::mpsc::{self, RecvTimeoutError};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tao::event_loop::{ControlFlow, EventLoopBuilder, EventLoopProxy};
use tray_icon::menu::{Menu, MenuEvent, MenuId, MenuItem, PredefinedMenuItem, Submenu};
use tray_icon::{Icon, TrayIconBuilder};

const POLL: Duration = Duration::from_secs(120);
const KEYCHAIN_SERVICE: &str = "com.jiraffe.tray";
const KEYCHAIN_USER: &str = "pairing";
/// The Forge web trigger for this Jira site. Override with JIRAFFE_FEED_URL.
const DEFAULT_FEED: &str = "https://f36243e8-874b-427c-8d20-cb4ae07b05ab.hello.atlassian-dev.net/x1/91IN7RSEZ-UABV5wcxjLt2bs4-0";

fn feed_url() -> String { std::env::var("JIRAFFE_FEED_URL").unwrap_or_else(|_| DEFAULT_FEED.to_string()) }

#[derive(Serialize, Deserialize, Clone)]
struct Creds { feed: String, token: String }

#[derive(Deserialize, Clone)]
struct Item { id: String, reason: String, key: String, summary: String, #[serde(default)] url: Option<String> }

#[derive(Deserialize)]
struct Feed { site: Option<String>, items: Vec<Item> }

enum FetchError { SignedOut, Other(String) }

enum UserEvent { Feed(Feed), SignedOut, Error(String), Menu(MenuEvent), SignInCode(String), SignInDone(Result<Creds, String>) }

// ---- credentials -----------------------------------------------------------------------

fn keychain() -> keyring::Entry { keyring::Entry::new(KEYCHAIN_SERVICE, KEYCHAIN_USER).expect("keychain") }

fn load_creds() -> Option<Creds> {
    keychain().get_password().ok().and_then(|s| serde_json::from_str(&s).ok())
}

fn save_creds(c: &Creds) -> Result<(), String> {
    keychain().set_password(&serde_json::to_string(c).unwrap()).map_err(|e| e.to_string())
}

fn clear_creds() { let _ = keychain().delete_credential(); }

#[derive(Deserialize)]
struct Start { device_secret: String, user_code: String, verify_url: String, interval: u64, expires_in: u64 }

#[derive(Deserialize)]
struct Poll { token: Option<String> }

/// Device-style sign-in: start a request, open Jira for the user to approve, poll for the token.
fn sign_in(proxy: EventLoopProxy<UserEvent>) {
    std::thread::spawn(move || {
        let result = (|| -> Result<Creds, String> {
            let feed = feed_url();
            let label = format!("{} ({})", gethostname::gethostname().to_string_lossy(), std::env::consts::OS);
            let st: Start = ureq::post(&format!("{feed}?op=start"))
                .send_json(serde_json::json!({ "label": label }))
                .map_err(|e| format!("Couldn't reach Jiraffe in Jira: {e}"))?
                .into_json().map_err(|e| e.to_string())?;
            let _ = proxy.send_event(UserEvent::SignInCode(st.user_code.clone()));
            open::that(&st.verify_url).map_err(|e| format!("Couldn't open the browser: {e}"))?;
            let deadline = std::time::Instant::now() + Duration::from_secs(st.expires_in);
            while std::time::Instant::now() < deadline {
                std::thread::sleep(Duration::from_secs(st.interval.max(1)));
                let r = ureq::post(&format!("{feed}?op=poll"))
                    .set("Authorization", &format!("Bearer {}", st.device_secret)).call();
                match r {
                    Ok(resp) if resp.status() == 200 => {
                        let p: Poll = resp.into_json().map_err(|e| e.to_string())?;
                        let token = p.token.ok_or("No token returned")?;
                        return Ok(Creds { feed, token });
                    }
                    Ok(_) => continue, // 202 pending
                    Err(ureq::Error::Status(403, _)) => return Err("The sign-in request was denied.".into()),
                    Err(ureq::Error::Status(410, _)) => return Err("The sign-in request expired.".into()),
                    Err(_) => continue, // transient network error: keep trying
                }
            }
            Err("The sign-in request expired.".into())
        })();
        let _ = proxy.send_event(UserEvent::SignInDone(result));
    });
}

// ---- polling ---------------------------------------------------------------------------

fn fetch(c: &Creds) -> Result<Feed, FetchError> {
    match ureq::get(&c.feed).set("Authorization", &format!("Bearer {}", c.token)).timeout(Duration::from_secs(30)).call() {
        Ok(r) => r.into_json::<Feed>().map_err(|e| FetchError::Other(e.to_string())),
        Err(ureq::Error::Status(401, _)) => Err(FetchError::SignedOut),
        Err(e) => Err(FetchError::Other(e.to_string())),
    }
}

fn spawn_poller(creds: Arc<Mutex<Option<Creds>>>, proxy: EventLoopProxy<UserEvent>) -> mpsc::Sender<()> {
    let (wake, rx) = mpsc::channel::<()>();
    std::thread::spawn(move || loop {
        let current = creds.lock().unwrap().clone();
        let ev = match current {
            None => UserEvent::SignedOut,
            Some(c) => match fetch(&c) {
                Ok(f) => UserEvent::Feed(f),
                Err(FetchError::SignedOut) => UserEvent::SignedOut,
                Err(FetchError::Other(e)) => UserEvent::Error(e),
            },
        };
        if proxy.send_event(ev).is_err() { break; }
        match rx.recv_timeout(POLL) { Err(RecvTimeoutError::Disconnected) => break, _ => {} }
    });
    wake
}

// ---- icon ------------------------------------------------------------------------------

// Yellow giraffe icon, generated by assets/make_icon.py.
const GIRAFFE_PNG: &[u8] = include_bytes!("../assets/giraffe-tray.png");

fn icon(alert: bool) -> Icon {
    let mut img = image::load_from_memory(GIRAFFE_PNG).expect("icon png").into_rgba8();
    let (w, h) = img.dimensions();
    if alert {
        // Red badge with a black ring in the top-left corner when attention is needed.
        let (cx, cy, r) = (w as f32 * 0.2, h as f32 * 0.2, w as f32 * 0.19);
        for (x, y, p) in img.enumerate_pixels_mut() {
            let d = ((x as f32 + 0.5 - cx).powi(2) + (y as f32 + 0.5 - cy).powi(2)).sqrt();
            if d <= r - 2.5 { *p = image::Rgba([230, 30, 30, 255]); }
            else if d <= r { *p = image::Rgba([0, 0, 0, 255]); }
        }
    }
    Icon::from_rgba(img.into_raw(), w, h).unwrap()
}

// ---- app -------------------------------------------------------------------------------

fn main() {
    let event_loop = EventLoopBuilder::<UserEvent>::with_user_event().build();
    #[cfg(target_os = "macos")]
    {
        use tao::platform::macos::{ActivationPolicy, EventLoopExtMacOS};
        let mut el = event_loop;
        el.set_activation_policy(ActivationPolicy::Accessory); // no Dock icon
        run(el);
    }
    #[cfg(not(target_os = "macos"))]
    run(event_loop);
}

struct Ids { quit: MenuId, sign_in: MenuId, sign_out: MenuId }

fn run(event_loop: tao::event_loop::EventLoop<UserEvent>) {
    let proxy = event_loop.create_proxy();
    MenuEvent::set_event_handler(Some({
        let p = proxy.clone();
        move |e| { let _ = p.send_event(UserEvent::Menu(e)); }
    }));

    let creds = Arc::new(Mutex::new(load_creds()));
    let wake = spawn_poller(creds.clone(), proxy.clone());

    let quit = MenuItem::new("Quit Jiraffe", true, None);
    let sign_in_item = MenuItem::new("Sign in…", true, None);
    let sign_out = MenuItem::new("Sign out", true, None);
    let ids = Ids { quit: quit.id().clone(), sign_in: sign_in_item.id().clone(), sign_out: sign_out.id().clone() };

    let mut tray = None;
    let mut seen: HashSet<String> = HashSet::new();
    let mut first = true;
    let mut links: Vec<(MenuId, String)> = vec![];
    let mut signing_in = false;

    event_loop.run(move |event, _, control_flow| {
        *control_flow = ControlFlow::Wait;
        let set_menu = |tray: &Option<tray_icon::TrayIcon>, menu: Menu, alert: bool, tip: String| {
            if let Some(t) = tray {
                t.set_menu(Some(Box::new(menu)));
                let _ = t.set_icon(Some(icon(alert)));
                let _ = t.set_tooltip(Some(tip));
            }
        };
        match event {
            tao::event::Event::NewEvents(tao::event::StartCause::Init) => {
                let menu = Menu::new();
                let _ = menu.append_items(&[&MenuItem::new("Checking…", false, None), &PredefinedMenuItem::separator(), &quit]);
                tray = Some(TrayIconBuilder::new().with_menu(Box::new(menu)).with_icon(icon(false))
                    .with_tooltip("Jiraffe").build().expect("tray"));
            }
            tao::event::Event::UserEvent(UserEvent::SignedOut) if !signing_in => {
                let menu = Menu::new();
                let _ = menu.append_items(&[
                    &MenuItem::new("Not signed in", false, None),
                    &sign_in_item, &PredefinedMenuItem::separator(), &quit,
                ]);
                links.clear();
                set_menu(&tray, menu, false, "Jiraffe: not signed in".into());
            }
            tao::event::Event::UserEvent(UserEvent::Feed(feed)) => {
                let items = feed.items;
                let site = feed.site.unwrap_or_default();
                // Notify only for items not seen before; summarise the first batch.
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
                        let url = i.url.clone().unwrap_or_else(|| format!("{}/browse/{}", site.trim_end_matches('/'), i.key));
                        links.push((mi.id().clone(), url));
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
                let _ = menu.append_items(&[&PredefinedMenuItem::separator(), &sign_out, &quit]);
                set_menu(&tray, menu, !items.is_empty(), format!("Jiraffe: {} item(s)", items.len()));
            }
            tao::event::Event::UserEvent(UserEvent::SignInCode(code)) => {
                let menu = Menu::new();
                let _ = menu.append_items(&[
                    &MenuItem::new("Approve in your browser…", false, None),
                    &MenuItem::new(format!("Code: {code}"), false, None),
                    &PredefinedMenuItem::separator(), &quit,
                ]);
                set_menu(&tray, menu, false, format!("Jiraffe: waiting for approval ({code})"));
                notify("Jiraffe: finish signing in", &format!("Log in to Jira in your browser and approve code {code}."));
            }
            tao::event::Event::UserEvent(UserEvent::SignInDone(r)) => {
                signing_in = false;
                match r.and_then(|c| save_creds(&c).map(|_| c)) {
                    Ok(c) => {
                        *creds.lock().unwrap() = Some(c);
                        first = true;
                        seen.clear();
                        notify("Jiraffe", "Signed in. Checking Jira…");
                    }
                    Err(msg) => notify("Jiraffe: sign-in failed", &msg),
                }
                let _ = wake.send(());
            }
            tao::event::Event::UserEvent(UserEvent::Error(e)) => {
                eprintln!("fetch failed: {e}");
                if let Some(t) = &tray { let _ = t.set_tooltip(Some(format!("Jiraffe: can't reach Jira ({e})"))); }
            }
            tao::event::Event::UserEvent(UserEvent::Menu(e)) => {
                if e.id == ids.quit {
                    *control_flow = ControlFlow::Exit;
                } else if e.id == ids.sign_in {
                    if !signing_in { signing_in = true; sign_in(proxy.clone()); }
                } else if e.id == ids.sign_out {
                    clear_creds();
                    *creds.lock().unwrap() = None;
                    let _ = wake.send(());
                } else if let Some((_, url)) = links.iter().find(|(id, _)| *id == e.id) {
                    let _ = open::that(url);
                }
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
