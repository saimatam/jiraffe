//! Jiraffe: a system-tray utility that alerts you only when Atlassian items need attention.
//! Cross-platform (macOS now, Windows later) via tao + tray-icon + notify-rust.
//!
//! Sign-in: "Sign in" opens Jira in the browser, where the user logs in the usual way and
//! approves a short code. Meanwhile the tray polls the Forge app and receives a per-device
//! token, stored in the OS keychain (macOS Keychain / Windows Credential Manager).

use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::sync::mpsc::{self, RecvTimeoutError};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tao::event_loop::{ControlFlow, EventLoopBuilder, EventLoopProxy};
use tray_icon::menu::{Menu, MenuEvent, MenuId, MenuItem, PredefinedMenuItem, Submenu};
use tray_icon::{Icon, TrayIconBuilder};

const KEYCHAIN_SERVICE: &str = "com.jiraffe.tray";
const KEYCHAIN_USER: &str = "pairing";
/// The Forge web trigger that brokers sign-in for every site. Override with JIRAFFE_BROKER_URL.
const DEFAULT_BROKER: &str = "https://f36243e8-874b-427c-8d20-cb4ae07b05ab.hello.atlassian-dev.net/x1/91IN7RSEZ-UABV5wcxjLt2bs4-0";

/// The large icon for dialogs: inside Jiraffe.app when packaged, else in the source tree.
fn icon_path() -> String {
    std::env::current_exe().ok()
        .and_then(|e| e.parent()?.parent().map(|c| c.join("Resources/giraffe-1024.png")))
        .filter(|p| p.exists())
        .map(|p| p.to_string_lossy().into_owned())
        .unwrap_or_else(|| concat!(env!("CARGO_MANIFEST_DIR"), "/assets/giraffe-1024.png").to_string())
}

/// When running from Jiraffe.app, make it start at login: point the LaunchAgent at this app.
#[cfg(target_os = "macos")]
fn register_login_item() {
    let Ok(exe) = std::env::current_exe() else { return };
    let exe = exe.to_string_lossy().into_owned();
    // Not from the disk image or a translocated copy: only from where the user installed it.
    if !exe.contains(".app/Contents/MacOS/") || exe.starts_with("/Volumes/") || exe.contains("/AppTranslocation/") { return; }
    let home = std::env::var("HOME").unwrap_or_default();
    let path = std::path::PathBuf::from(&home).join("Library/LaunchAgents/com.jiraffe.tray.plist");
    let esc = |s: &str| s.replace('&', "&amp;").replace('<', "&lt;");
    let plist = format!(r#"<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>com.jiraffe.tray</string>
  <key>ProgramArguments</key><array><string>{}</string></array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>
  <key>ProcessType</key><string>Interactive</string>
  <key>StandardErrorPath</key><string>{}/Library/Logs/jiraffe.log</string>
</dict></plist>
"#, esc(&exe), esc(&home));
    if std::fs::read_to_string(&path).ok().as_deref() == Some(plist.as_str()) { return; }
    if let Some(dir) = path.parent() { let _ = std::fs::create_dir_all(dir); }
    if std::fs::write(&path, plist).is_ok() { eprintln!("{} start at login: {exe}", stamp()); }
}

/// The server a site's trays sign in through: JIRAFFE_BROKER_URL (testing), else the address
/// saved for that site, else the built-in development server.
fn broker_url(site: &str) -> String {
    std::env::var("JIRAFFE_BROKER_URL").ok()
        .or_else(|| load_prefs().servers.get(site).cloned())
        .unwrap_or_else(|| DEFAULT_BROKER.to_string())
}

/// Checks a pasted server address: it must be a Forge web trigger that answers like Jiraffe.
fn check_server(text: &str) -> Result<String, String> {
    let url = text.trim().trim_end_matches('/').split('?').next().unwrap_or("").to_string();
    let host = url.strip_prefix("https://").and_then(|r| r.split('/').next()).unwrap_or("");
    let forge = host.ends_with(".atlassian-dev.net") || host.ends_with(".atlassian.app");
    if !forge || !url.contains("/x1/") {
        return Err("That isn't a Jiraffe server address. Ask your Jira admin: it's shown under Apps › Jiraffe settings and starts with https://.".into());
    }
    // A Jiraffe server answers an unknown sign-in request with 410 Gone.
    match ureq::post(&format!("{url}?op=poll")).set("Authorization", "Bearer jrd_check").timeout(Duration::from_secs(20)).call() {
        Err(ureq::Error::Status(410, _)) => Ok(url),
        Err(ureq::Error::Transport(e)) => Err(format!("Couldn't reach that server: {e}")),
        _ => Err("That address answered, but not like a Jiraffe server. Check it with your Jira admin.".into()),
    }
}

/// Asks for the server address for a site, re-asking until it checks out. None if cancelled.
fn ask_server(site: &str, default: &str) -> Option<String> {
    let mut prompt = format!("Paste the Jiraffe server address for {site}.\nYour Jira admin finds it under Apps › Jiraffe settings.");
    let mut value = default.to_string();
    loop {
        let answer = tinyfiledialogs::input_box("Jiraffe: server address", &prompt, &value)?;
        if answer.trim().is_empty() { return None; }
        match check_server(&answer) {
            Ok(url) => return Some(url),
            Err(e) => { prompt = e; value = answer; }
        }
    }
}

/// Asks which Jira site to use. Accepts "acme", "acme.atlassian.net" or a full URL.
fn ask_site(default: &str) -> Option<String> {
    let answer = tinyfiledialogs::input_box(
        "Jiraffe: sign in",
        "Which Jira site? (for example acme or acme.atlassian.net)",
        default,
    )?;
    let host = answer.trim().trim_start_matches("https://").trim_start_matches("http://")
        .split('/').next().unwrap_or("").to_lowercase();
    if host.is_empty() { return None; }
    Some(if host.contains('.') { host } else { format!("{host}.atlassian.net") })
}

#[derive(Serialize, Deserialize, Clone)]
struct Creds { feed: String, token: String, #[serde(default)] site: String }

#[derive(Serialize, Deserialize, Clone)]
struct Item {
    #[serde(default)] kind: String,
    id: String, reason: String, key: String, summary: String,
    #[serde(default)] url: Option<String>,
    #[serde(default)] related: Vec<RelatedGroup>,
}

/// Related info across Atlassian apps (linked issues, Confluence pages, pull requests, goals).
#[derive(Serialize, Deserialize, Clone)]
struct RelatedGroup { label: String, links: Vec<RelatedLink> }

#[derive(Serialize, Deserialize, Clone)]
struct RelatedLink { title: String, url: String }

#[derive(Deserialize, Clone)]
struct Feed { site: Option<String>, items: Vec<Item> }

enum FetchError { SignedOut, Other(String) }

enum UserEvent { MapOpen(String), MapIpc(tao::window::WindowId, String), MapData(tao::window::WindowId, String, String), Filters(Vec<Filter>), Feed(Feed), IconFrame(usize), SignedOut, Error(String), Menu(MenuEvent), SignInCode(String), SignInDone(Result<Creds, String>) }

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
struct Poll { token: Option<String>, feed: Option<String>, site: Option<String> }

/// Device-style sign-in: start a request, open Jira for the user to approve, poll for the token.
fn sign_in(proxy: EventLoopProxy<UserEvent>, site: String) {
    std::thread::spawn(move || {
        let result = (|| -> Result<Creds, String> {
            let broker = broker_url(&site);
            let label = format!("{} ({})", gethostname::gethostname().to_string_lossy(), std::env::consts::OS);
            let st: Start = ureq::post(&format!("{broker}?op=start"))
                .send_json(serde_json::json!({ "label": label, "site": site }))
                .map_err(|e| format!("Couldn't start sign-in for {site}: {e}"))?
                .into_json().map_err(|e| e.to_string())?;
            let _ = proxy.send_event(UserEvent::SignInCode(st.user_code.clone()));
            open::that(&st.verify_url).map_err(|e| format!("Couldn't open the browser: {e}"))?;
            let deadline = std::time::Instant::now() + Duration::from_secs(st.expires_in);
            while std::time::Instant::now() < deadline {
                std::thread::sleep(Duration::from_secs(st.interval.max(1)));
                let r = ureq::post(&format!("{broker}?op=poll"))
                    .set("Authorization", &format!("Bearer {}", st.device_secret)).call();
                match r {
                    Ok(resp) if resp.status() == 200 => {
                        let p: Poll = resp.into_json().map_err(|e| e.to_string())?;
                        let (Some(token), Some(feed)) = (p.token, p.feed) else { return Err("No token returned".into()) };
                        return Ok(Creds { feed, token, site: p.site.unwrap_or_else(|| format!("https://{site}")) });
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

// ---- preferences ---------------------------------------------------------------------

/// Alert kinds the user can turn on or off: (kind from the feed, label shown to the user).
const KINDS: &[(&str, &str)] = &[
    ("assigned", "Newly assigned to me"),
    ("overdue", "Overdue"),
    ("due-soon", "Due within 2 days"),
    ("blocker", "High priority on me"),
    ("reported-updated", "Updates on issues I reported"),
    ("jira-mention", "Jira comment mentions"),
    ("mention", "Confluence mentions"),
    ("related-issue", "Changes to issues linked to mine"),
    ("related-page", "Edits to pages linked to my issues"),
];
const RELATED_LABEL: &str = "Show related work";

#[derive(Serialize, Deserialize, Clone, Default)]
struct Prefs {
    #[serde(default)] off: HashSet<String>,
    #[serde(default)] hide_related: bool,
    /// Alerts older than this many days are removed automatically (pinned ones stay).
    #[serde(default)] keep_days: Option<u64>,
    /// How often to check for notifications, in minutes.
    #[serde(default)] poll_minutes: Option<u64>,
    /// Nod the menu bar giraffe when new alerts arrive.
    #[serde(default)] animate: Option<bool>,
    /// Last key typed into "Show mind map for…".
    #[serde(default)] last_map_key: String,
    /// Jiraffe server address for each Jira site (host name -> web trigger URL).
    #[serde(default)] servers: HashMap<String, String>,
}

const KEEP_CHOICES: &[u64] = &[1, 3, 7, 14, 30];
const DEFAULT_KEEP_DAYS: u64 = 7;
const DEFAULT_POLL_MINUTES: u64 = 5;
const POLL_RANGE: (u64, u64) = (1, 60);

impl Prefs {
    fn wants(&self, kind: &str) -> bool { !self.off.contains(kind) }
    fn keep_days(&self) -> u64 { self.keep_days.unwrap_or(DEFAULT_KEEP_DAYS) }
    fn animate(&self) -> bool { self.animate.unwrap_or(true) }
    fn poll_minutes(&self) -> u64 { self.poll_minutes.unwrap_or(DEFAULT_POLL_MINUTES).clamp(POLL_RANGE.0, POLL_RANGE.1) }
}

/// Per-alert state kept on this Mac: when each alert was first seen, pinned alerts
/// (a snapshot, so they stay even after Jira stops reporting them) and deleted alerts.
#[derive(Serialize, Deserialize, Default)]
struct AlertState {
    #[serde(default)] first_seen: HashMap<String, u64>,
    #[serde(default)] pinned: HashMap<String, Item>,
    #[serde(default)] deleted: HashMap<String, u64>,
    /// Alerts the user has opened or acted on (no red dot), with when.
    #[serde(default)] read: HashMap<String, u64>,
}

fn state_path() -> std::path::PathBuf { prefs_path().with_file_name("alerts.json") }

fn load_state() -> AlertState {
    std::fs::read_to_string(state_path()).ok().and_then(|s| serde_json::from_str(&s).ok()).unwrap_or_default()
}

fn save_state(st: &AlertState) {
    let path = state_path();
    if let Some(dir) = path.parent() { let _ = std::fs::create_dir_all(dir); }
    let _ = std::fs::write(path, serde_json::to_string(st).unwrap());
}

enum Action { Pin(String), Unpin(String), Delete(String), Map(String, String), Open(String, String) }

fn prefs_path() -> std::path::PathBuf {
    #[cfg(target_os = "windows")]
    let base = std::path::PathBuf::from(std::env::var("APPDATA").unwrap_or_default());
    #[cfg(not(target_os = "windows"))]
    let base = std::path::PathBuf::from(std::env::var("HOME").unwrap_or_default()).join("Library/Application Support");
    base.join("Jiraffe").join("prefs.json")
}

fn load_prefs() -> Prefs {
    std::fs::read_to_string(prefs_path()).ok().and_then(|s| serde_json::from_str(&s).ok()).unwrap_or_default()
}

fn save_prefs(p: &Prefs) {
    let path = prefs_path();
    if let Some(dir) = path.parent() { let _ = std::fs::create_dir_all(dir); }
    let _ = std::fs::write(path, serde_json::to_string_pretty(p).unwrap());
}

/// Preferences dialog: a native macOS alert with one real checkbox per alert type.
/// Built with JavaScript for Automation (Cocoa bridge), so no extra GUI toolkit is needed.
/// Returns None if cancelled.
#[cfg(target_os = "macos")]
fn prefs_dialog(p: &Prefs, site: &str) -> Option<Prefs> {
    let rows: Vec<serde_json::Value> = KINDS.iter().map(|(k, l)| serde_json::json!([k, l, p.wants(k)]))
        .chain([serde_json::json!(["__animate", "Animate the menu bar icon for new alerts", p.animate()]), serde_json::json!(["__related", RELATED_LABEL, !p.hide_related])]).collect();
    let script = format!(r#"
ObjC.import('Cocoa');
const rows = {rows};
const app = $.NSApplication.sharedApplication;
app.setActivationPolicy($.NSApplicationActivationPolicyAccessory);
const alert = $.NSAlert.alloc.init;
alert.messageText = 'Jiraffe Preferences';
const ic = $.NSImage.alloc.initWithContentsOfFile({icon});
if (ic && !ic.isNil()) alert.icon = ic;
alert.informativeText = 'Notify me about:';
alert.addButtonWithTitle('Save');
alert.addButtonWithTitle('Cancel');
const h = 24, w = 380, gap = 10, keepH = 104;
const total = rows.length * h + gap + keepH;
const view = $.NSView.alloc.initWithFrame($.NSMakeRect(0, 0, w, total));
const boxes = rows.map((r, i) => {{
  let y = total - (i + 1) * h;
  if (i === rows.length - 1) y = keepH;
  const b = $.NSButton.alloc.initWithFrame($.NSMakeRect(0, y, w, h));
  b.setButtonType($.NSButtonTypeSwitch);
  b.title = r[1];
  b.state = r[2] ? $.NSControlStateValueOn : $.NSControlStateValueOff;
  view.addSubview(b);
  return b;
}});
// "Check for notifications every N minutes".
const pl = $.NSTextField.labelWithString('Check for notifications every');
pl.frame = $.NSMakeRect(0, 74, 190, 20);
view.addSubview(pl);
const poll = $.NSTextField.alloc.initWithFrame($.NSMakeRect(192, 72, 44, 24));
poll.stringValue = String({poll});
poll.alignment = $.NSTextAlignmentRight;
view.addSubview(poll);
const pu = $.NSTextField.labelWithString('minutes');
pu.frame = $.NSMakeRect(242, 74, 90, 20);
view.addSubview(pu);
// "Delete alerts after" pop-up at the bottom.
const label = $.NSTextField.labelWithString('Delete alerts after:');
label.frame = $.NSMakeRect(0, 40, 140, 20);
view.addSubview(label);
const pop = $.NSPopUpButton.alloc.initWithFramePullsDown($.NSMakeRect(140, 36, 120, 26), false);
const choices = {choices};
choices.forEach(d => pop.addItemWithTitle(d === 1 ? '1 day' : d + ' days'));
pop.selectItemAtIndex(Math.max(0, choices.indexOf({keep})));
view.addSubview(pop);
// Server address for the signed-in site (where its trays sign in).
const sl = $.NSTextField.labelWithString('Server address:');
sl.frame = $.NSMakeRect(0, 6, 110, 20);
view.addSubview(sl);
const server = $.NSTextField.alloc.initWithFrame($.NSMakeRect(112, 2, w - 112, 24));
server.stringValue = {server};
server.placeholderString = 'Sign in first';
server.enabled = {has_site};
server.toolTip = 'From your Jira admin: Apps › Jiraffe settings';
view.addSubview(server);
alert.accessoryView = view;
app.activateIgnoringOtherApps(true);
alert.window.level = $.NSFloatingWindowLevel;
if (alert.runModal != $.NSAlertFirstButtonReturn) {{ '__cancel__'; }}
else {{ JSON.stringify({{ on: rows.filter((r, i) => boxes[i].state == $.NSControlStateValueOn).map(r => r[0]), keep: choices[pop.indexOfSelectedItem], server: server.stringValue.js, poll: Math.min({pmax}, Math.max({pmin}, parseInt(poll.stringValue.js, 10) || {pdef})) }}); }}
"#, rows = serde_json::Value::Array(rows), choices = serde_json::json!(KEEP_CHOICES), keep = p.keep_days(), poll = p.poll_minutes(), pmin = POLL_RANGE.0, pmax = POLL_RANGE.1, pdef = DEFAULT_POLL_MINUTES,
        server = serde_json::json!(if site.is_empty() { String::new() } else { broker_url(site) }), has_site = !site.is_empty(),
        icon = serde_json::json!(icon_path()));
    let out = std::process::Command::new("osascript").args(["-l", "JavaScript", "-e", &script]).output().ok()?;
    let text = String::from_utf8_lossy(&out.stdout).trim().to_string();
    if !out.status.success() || text == "__cancel__" {
        if !out.status.success() { eprintln!("prefs dialog failed: {}", String::from_utf8_lossy(&out.stderr)); }
        return None;
    }
    #[derive(Deserialize)]
    struct Answer { on: HashSet<String>, keep: u64, poll: u64, #[serde(default)] server: String }
    let Answer { on, keep, poll, server } = serde_json::from_str(&text).ok()?;
    Some(Prefs {
        off: KINDS.iter().filter(|(k, _)| !on.contains(*k)).map(|(k, _)| k.to_string()).collect(),
        hide_related: !on.contains("__related"),
        keep_days: Some(keep),
        poll_minutes: Some(poll.clamp(POLL_RANGE.0, POLL_RANGE.1)),
        animate: Some(on.contains("__animate")),
        last_map_key: p.last_map_key.clone(),
        servers: {
            let mut m = p.servers.clone();
            let server = server.trim();
            if !site.is_empty() && !server.is_empty() && server != broker_url(site) {
                match check_server(server) {
                    Ok(url) => { m.insert(site.to_string(), url); }
                    Err(e) => notify("Jiraffe: server address not changed", &e),
                }
            }
            m
        },
    })
}

#[cfg(not(target_os = "macos"))]
fn prefs_dialog(_: &Prefs, _: &str) -> Option<Prefs> { None } // Windows: use the Preferences submenu checkboxes for now.

// ---- custom JQL filters ------------------------------------------------------------------

/// A user-defined JQL filter, stored on the server so it follows the user across devices.
/// `builder` is the Mac editor's drop-down state, kept so the filter reopens as it was built.
#[derive(Serialize, Deserialize, Clone)]
struct Filter { id: String, name: String, jql: String, #[serde(default)] builder: Option<serde_json::Value> }

#[derive(Deserialize)]
struct FilterList { #[serde(default)] filters: Vec<Filter>, #[serde(default)] error: Option<String> }

fn op_url(c: &Creds, op: &str) -> String {
    format!("{}{}op={op}", c.feed, if c.feed.contains('?') { '&' } else { '?' })
}

fn get_filters(c: &Creds) -> Result<Vec<Filter>, String> {
    let r: FilterList = ureq::get(&op_url(c, "filters")).set("Authorization", &format!("Bearer {}", c.token))
        .timeout(Duration::from_secs(30)).call().map_err(|e| e.to_string())?.into_json().map_err(|e| e.to_string())?;
    Ok(r.filters)
}

/// Saves the whole list; the server checks every query and answers with an error message if one is invalid.
fn put_filters(c: &Creds, list: &[Filter]) -> Result<Vec<Filter>, String> {
    let resp = ureq::post(&op_url(c, "filters")).set("Authorization", &format!("Bearer {}", c.token))
        .timeout(Duration::from_secs(30)).send_json(serde_json::json!({ "filters": list }));
    let body: FilterList = match resp {
        Ok(r) => r.into_json().map_err(|e| e.to_string())?,
        Err(ureq::Error::Status(_, r)) => r.into_json().map_err(|e| e.to_string())?,
        Err(e) => return Err(e.to_string()),
    };
    match body.error { Some(e) => Err(e), None => Ok(body.filters) }
}

const FILTER_EDITOR_JS: &str = include_str!("../assets/filter-editor.js");

#[derive(Deserialize)]
struct EditorResult { action: String, #[serde(default)] error: Option<String>, #[serde(default)] name: String, #[serde(default)] jql: String, #[serde(default)] builder: Option<serde_json::Value> }

/// Opens the native filter editor window and waits for it to close.
fn run_filter_editor(meta: &serde_json::Value, filter: Option<&Filter>, error: Option<&str>) -> Option<EditorResult> {
    let icon = icon_path();
    let input = serde_json::json!({ "meta": meta, "filter": filter, "error": error, "icon": icon });
    let script = format!("const INPUT = {input};\n{FILTER_EDITOR_JS}");
    let out = std::process::Command::new("osascript").args(["-l", "JavaScript", "-e", &script]).output().ok()?;
    if !out.status.success() { eprintln!("{} filter editor failed: {}", stamp(), String::from_utf8_lossy(&out.stderr)); }
    serde_json::from_slice(String::from_utf8_lossy(&out.stdout).trim().as_bytes()).ok()
}

/// Edits (or, with `editing` = None, creates) a filter on a background thread: opens the editor,
/// saves through the server and reopens the editor with the server's message if the JQL is invalid.
fn edit_filter(creds: Creds, editing: Option<String>, proxy: EventLoopProxy<UserEvent>) {
    std::thread::spawn(move || {
        let meta = ureq::get(&op_url(&creds, "filterMeta")).set("Authorization", &format!("Bearer {}", creds.token))
            .timeout(Duration::from_secs(30)).call().ok().and_then(|r| r.into_json::<serde_json::Value>().ok())
            .unwrap_or_else(|| serde_json::json!({}));
        let mut list = match get_filters(&creds) { Ok(l) => l, Err(e) => { notify("Jiraffe: filters", &format!("Couldn't load your filters: {e}")); return; } };
        let mut draft: Option<Filter> = editing.as_ref().and_then(|id| list.iter().find(|f| &f.id == id).cloned());
        let mut error: Option<String> = None;
        loop {
            let Some(res) = run_filter_editor(&meta, draft.as_ref(), error.as_deref()) else { return };
            let mut next = list.clone();
            match res.action.as_str() {
                "invalid" => {
                    // Reopen with the message, keeping what the user entered.
                    let id = draft.as_ref().map(|d| d.id.clone()).unwrap_or_default();
                    draft = Some(Filter { id, name: res.name, jql: res.jql, builder: res.builder });
                    error = res.error;
                    continue;
                }
                "save" => {
                    let f = Filter {
                        id: draft.as_ref().map(|d| d.id.clone()).filter(|id| !id.is_empty()).unwrap_or_default(),
                        name: res.name, jql: res.jql, builder: res.builder,
                    };
                    match next.iter_mut().find(|x| !f.id.is_empty() && x.id == f.id) {
                        Some(x) => *x = f.clone(),
                        None => next.push(f.clone()),
                    }
                    draft = Some(f);
                }
                "delete" => { if let Some(d) = &draft { next.retain(|x| x.id != d.id); } }
                _ => return,
            }
            match put_filters(&creds, &next) {
                Ok(saved) => { list = saved; let _ = proxy.send_event(UserEvent::Filters(list)); return; }
                Err(e) => error = Some(e),
            }
        }
    });
}

// ---- mind map window -----------------------------------------------------------------------

const MINDMAP_HTML: &str = include_str!("../assets/mindmap.html");

/// Turns what the user typed (a key in any case, or a Jira link) into an issue key.
fn parse_issue_key(text: &str) -> Option<String> {
    let t = text.trim();
    let candidate = match t.find("/browse/") {
        Some(i) => t[i + 8..].split(|c: char| c == '/' || c == '?' || c == '#').next().unwrap_or(""),
        None => t.split('?').next().unwrap_or(""),
    };
    let key: String = candidate.chars().filter(|c| !c.is_whitespace()).collect::<String>().to_uppercase();
    is_issue_key(&key).then_some(key)
}

/// Asks for an issue key; asks again after an invalid one. None if cancelled.
fn ask_issue_key(default: &str) -> Option<String> {
    let mut prompt = "Enter a Jira issue key or link (for example MOBL-58):";
    let mut value = default.to_string();
    loop {
        let answer = tinyfiledialogs::input_box("Jiraffe: show mind map", prompt, &value)?;
        if answer.trim().is_empty() { return None; }
        if let Some(k) = parse_issue_key(&answer) { return Some(k); }
        prompt = "That isn't an issue key. Enter one like MOBL-58, or paste a Jira link:";
        value = answer;
    }
}

fn is_issue_key(k: &str) -> bool {
    let mut parts = k.splitn(2, '-');
    let (p, n) = (parts.next().unwrap_or(""), parts.next().unwrap_or(""));
    !p.is_empty() && p.chars().next().is_some_and(|c| c.is_ascii_uppercase())
        && p.chars().all(|c| c.is_ascii_uppercase() || c.is_ascii_digit() || c == '_')
        && !n.is_empty() && n.chars().all(|c| c.is_ascii_digit())
}

/// Fetches the mind map data for one issue on a background thread and hands it to the window.
fn fetch_map(creds: Creds, window: tao::window::WindowId, key: String, proxy: EventLoopProxy<UserEvent>) {
    std::thread::spawn(move || {
        let url = format!("{}&key={}", op_url(&creds, "mindmap"), key);
        let body = match ureq::get(&url).set("Authorization", &format!("Bearer {}", creds.token)).timeout(Duration::from_secs(60)).call() {
            Ok(r) => r.into_string().unwrap_or_else(|e| serde_json::json!({ "error": e.to_string() }).to_string()),
            Err(ureq::Error::Status(_, r)) => r.into_string().unwrap_or_default(),
            Err(e) => serde_json::json!({ "error": format!("Couldn't reach Jiraffe: {e}") }).to_string(),
        };
        let _ = proxy.send_event(UserEvent::MapData(window, key, body));
    });
}

const HELP_HTML: &str = include_str!("../assets/help.html");

/// The searchable user guide in its own window; web links open in the browser.
fn open_help_window(elwt: &tao::event_loop::EventLoopWindowTarget<UserEvent>, proxy: &EventLoopProxy<UserEvent>) -> Option<(tao::window::Window, wry::WebView)> {
    let window = tao::window::WindowBuilder::new()
        .with_title("Jiraffe user guide")
        .with_inner_size(tao::dpi::LogicalSize::new(1050.0, 780.0))
        .build(elwt).ok()?;
    let nav = proxy.clone();
    let view = wry::WebViewBuilder::new()
        .with_html(HELP_HTML)
        .with_accept_first_mouse(true)
        .with_navigation_handler(move |url: String| {
            if url.starts_with("https://") || url.starts_with("http://") { let _ = nav.send_event(UserEvent::MapOpen(url)); return false; }
            true
        })
        .build(&window).map_err(|e| eprintln!("{} help window: {e}", stamp())).ok()?;
    window.set_focus();
    Some((window, view))
}

struct MapWindow { window: tao::window::Window, view: wry::WebView, key: String }

fn open_map_window(elwt: &tao::event_loop::EventLoopWindowTarget<UserEvent>, key: &str, proxy: &EventLoopProxy<UserEvent>) -> Option<MapWindow> {
    let window = tao::window::WindowBuilder::new()
        .with_title(format!("Jiraffe · {key} mind map"))
        .with_inner_size(tao::dpi::LogicalSize::new(1200.0, 800.0))
        .build(elwt).ok()?;
    let id = window.id();
    let p = proxy.clone();
    let nav = proxy.clone();
    let view = wry::WebViewBuilder::new()
        .with_html(MINDMAP_HTML)
        // One click works even when the window isn't focused.
        .with_accept_first_mouse(true)
        // Clicking a node navigates to its link; open web links in the browser instead.
        .with_navigation_handler(move |url: String| {
            if url.starts_with("https://") || url.starts_with("http://") {
                let _ = nav.send_event(UserEvent::MapOpen(url));
                return false;
            }
            true
        })
        .with_ipc_handler(move |req: wry::http::Request<String>| { let _ = p.send_event(UserEvent::MapIpc(id, req.into_body())); })
        .build(&window).map_err(|e| eprintln!("{} map window: {e}", stamp())).ok()?;
    window.set_focus();
    Some(MapWindow { window, view, key: key.to_string() })
}

#[derive(Deserialize)]
struct MapMsg { #[serde(rename = "type")] kind: String, #[serde(default)] url: String, #[serde(default)] key: String, #[serde(default)] data: String }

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
        let every = Duration::from_secs(load_prefs().poll_minutes() * 60);
        match rx.recv_timeout(every) { Err(RecvTimeoutError::Disconnected) => break, _ => {} }
    });
    wake
}

// ---- icon ------------------------------------------------------------------------------

// Yellow giraffe icon, generated by assets/make_icon.py.
const GIRAFFE_PNG: &[u8] = include_bytes!("../assets/giraffe-tray.png");
/// The nod: the head dips and comes back up, twice. Indexes into NOD_PNGS (0 = resting icon).
const NOD_PNGS: [&[u8]; 4] = [GIRAFFE_PNG, include_bytes!("../assets/giraffe-nod-1.png"),
    include_bytes!("../assets/giraffe-nod-2.png"), include_bytes!("../assets/giraffe-nod-3.png")];
const NOD_SEQ: &[usize] = &[1, 2, 3, 3, 2, 1, 0, 0, 1, 2, 3, 3, 2, 1, 0, 0, 1, 2, 3, 2, 1, 0];
const NOD_FRAME: Duration = Duration::from_millis(125);

/// True when the user has turned on Reduce Motion in Accessibility settings.
fn reduce_motion() -> bool {
    #[cfg(target_os = "macos")]
    { std::process::Command::new("defaults").args(["read", "com.apple.universalaccess", "reduceMotion"]).output()
        .map(|o| String::from_utf8_lossy(&o.stdout).trim() == "1").unwrap_or(false) }
    #[cfg(not(target_os = "macos"))]
    { false }
}

/// Plays the nod by sending one IconFrame event per frame.
fn play_nod(proxy: EventLoopProxy<UserEvent>) {
    std::thread::spawn(move || for &f in NOD_SEQ {
        if proxy.send_event(UserEvent::IconFrame(f)).is_err() { return; }
        std::thread::sleep(NOD_FRAME);
    });
}

fn icon(alert: bool) -> Icon { icon_frame(0, alert) }

/// Small menu icon: a red dot for unread, or a blank of the same size to keep text aligned.
fn dot_icon(unread: bool) -> tray_icon::menu::Icon {
    let n = 32u32;
    let mut img = image::RgbaImage::new(n, n);
    if unread {
        for (x, y, p) in img.enumerate_pixels_mut() {
            let d = ((x as f32 + 0.5 - 16.0).powi(2) + (y as f32 + 0.5 - 16.0).powi(2)).sqrt();
            if d <= 8.0 { *p = image::Rgba([230, 30, 30, 255]); }
            else if d <= 9.0 { *p = image::Rgba([230, 30, 30, ((9.0 - d) * 255.0) as u8]); }
        }
    }
    tray_icon::menu::Icon::from_rgba(img.into_raw(), n, n).unwrap()
}

fn icon_frame(frame: usize, alert: bool) -> Icon {
    let mut img = image::load_from_memory(NOD_PNGS[frame]).expect("icon png").into_rgba8();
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
    #[cfg(target_os = "macos")]
    register_login_item();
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

struct Ids { check_now: MenuId, help: MenuId, quit: MenuId, sign_in: MenuId, sign_out: MenuId, switch_site: MenuId, prefs_dialog: MenuId }

fn run(event_loop: tao::event_loop::EventLoop<UserEvent>) {
    let proxy = event_loop.create_proxy();
    MenuEvent::set_event_handler(Some({
        let p = proxy.clone();
        move |e| { let _ = p.send_event(UserEvent::Menu(e)); }
    }));

    let creds = Arc::new(Mutex::new(load_creds()));
    let wake = spawn_poller(creds.clone(), proxy.clone());

    let quit = MenuItem::new("Quit Jiraffe", true, None);
    let help_item = MenuItem::new("Help…", true, None);
    let sign_in_item = MenuItem::new("Sign in…", true, None);
    let sign_out = MenuItem::new("Sign out", true, None);
    let switch_site = MenuItem::new("Switch site…", true, None);
    let prefs_item = MenuItem::new("Preferences…", true, None);
    let check_now = MenuItem::new("Check now", true, None);
    let clear_dots = MenuItem::new("Clear all dots", true, None);
    let map_for = MenuItem::new("Show mind map for…", true, None);
    let map_for_id = map_for.id().clone();
    let clear_dots_id = clear_dots.id().clone();
    let ids = Ids { check_now: check_now.id().clone(), help: help_item.id().clone(), quit: quit.id().clone(), sign_in: sign_in_item.id().clone(), sign_out: sign_out.id().clone(), switch_site: switch_site.id().clone(), prefs_dialog: prefs_item.id().clone() };

    // Alert types, related work and retention are all set in the Preferences… dialog.
    let mut prefs = load_prefs();
    let filters_menu = Submenu::new("JQL filters", true);
    let new_filter = MenuItem::new("New filter…", true, None);
    let new_filter_id = new_filter.id().clone();
    let mut filter_items: Vec<(MenuItem, String)> = vec![];
    let _ = filters_menu.append(&new_filter);
    // Load the user's filters into the menu in the background.
    if let Some(c) = creds.lock().unwrap().clone() {
        let p = proxy.clone();
        std::thread::spawn(move || { if let Ok(l) = get_filters(&c) { let _ = p.send_event(UserEvent::Filters(l)); } });
    }
    let mut state = load_state();
    let mut last_feed: Option<Feed> = None;
    let mut actions: Vec<(MenuId, Action)> = vec![];

    let mut tray = None;
    let mut seen: HashSet<String> = HashSet::new();
    let mut first = true;
    let mut links: Vec<(MenuId, String)> = vec![];
    let mut signing_in = false;
    let mut alerting = false;
    let mut current_ids: Vec<String> = vec![];

    let mut maps: HashMap<tao::window::WindowId, MapWindow> = HashMap::new();
    let mut help: Option<(tao::window::Window, wry::WebView)> = None;
    event_loop.run(move |event, elwt, control_flow| {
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
                // JIRAFFE_OPEN_MAP=KEY opens that issue's mind map at start (for demos and testing).
                if let Ok(key) = std::env::var("JIRAFFE_OPEN_MAP") {
                    if is_issue_key(&key) { if let Some(m) = open_map_window(elwt, &key, &proxy) { maps.insert(m.window.id(), m); } }
                }
            }
            tao::event::Event::UserEvent(UserEvent::IconFrame(f)) => {
                if let Some(t) = &tray { let _ = t.set_icon(Some(icon_frame(f, alerting))); }
            }
            tao::event::Event::UserEvent(UserEvent::SignedOut) if !signing_in => {
                alerting = false;
                let menu = Menu::new();
                let _ = menu.append_items(&[
                    &MenuItem::new("Not signed in", false, None),
                    &sign_in_item, &PredefinedMenuItem::separator(), &help_item, &quit,
                ]);
                links.clear();
                set_menu(&tray, menu, false, "Jiraffe: not signed in".into());
            }
            tao::event::Event::UserEvent(UserEvent::Feed(feed)) => {
                last_feed = Some(feed.clone());
                let all_items = feed.items;
                eprintln!("{} feed: {} item(s)", stamp(), all_items.len());
                let site = feed.site.unwrap_or_default();

                // Retention, pins and deletes. Pinned alerts are refreshed from the feed and kept
                // when it no longer lists them; deleted and expired alerts are hidden.
                let now = stamp();
                let max_age = prefs.keep_days() * 86_400;
                for i in &all_items {
                    state.first_seen.entry(i.id.clone()).or_insert(now);
                    if state.pinned.contains_key(&i.id) { state.pinned.insert(i.id.clone(), i.clone()); }
                }
                let live: HashSet<String> = all_items.iter().map(|i| i.id.clone()).collect();
                // Forget bookkeeping for alerts that are gone from the feed and past retention.
                state.first_seen.retain(|id, t| live.contains(id) || state.pinned.contains_key(id) || now - *t <= max_age);
                state.deleted.retain(|id, t| live.contains(id) || now - *t <= max_age);
                state.read.retain(|id, t| live.contains(id) || state.pinned.contains_key(id) || now - *t <= max_age);
                save_state(&state);
                let mut all_items: Vec<Item> = all_items.into_iter()
                    .filter(|i| !state.deleted.contains_key(&i.id))
                    .filter(|i| state.pinned.contains_key(&i.id) || now - state.first_seen.get(&i.id).copied().unwrap_or(now) <= max_age)
                    .collect();
                for (id, p) in &state.pinned { if !live.contains(id) { all_items.push(p.clone()); } }
                // Notify only for items not seen before; summarise the first batch.
                // Kinds turned off in Preferences are neither notified nor listed.
                let items: Vec<Item> = all_items.iter().filter(|i| prefs.wants(&i.kind)).cloned()
                    .map(|mut i| { if prefs.hide_related { i.related.clear(); } i }).collect();
                let fresh: Vec<&Item> = items.iter().filter(|i| !seen.contains(&i.id)).collect();
                if first && !fresh.is_empty() {
                    notify("Jiraffe", &format!("{} item(s) need your attention", fresh.len()));
                } else {
                    for i in &fresh { notify(&format!("{} · {}", i.reason, i.key), &i.summary); }
                }
                if !fresh.is_empty() && prefs.animate() && !reduce_motion() { play_nod(proxy.clone()); }
                first = false;
                seen = all_items.iter().map(|i| i.id.clone()).collect();

                let menu = Menu::new();
                links.clear();
                actions.clear();
                if items.is_empty() {
                    let _ = menu.append(&MenuItem::new("All clear ✓", false, None));
                } else {
                    let mut groups: Vec<(String, Submenu)> = vec![];
                    let pinned_group = Submenu::new("Pinned", true);
                    let mut pinned_n = 0;
                    for i in &items {
                        let title = format!("{}  {}", i.key, truncate(&i.summary, 60));
                        let url = i.url.clone().unwrap_or_else(|| format!("{}/browse/{}", site.trim_end_matches('/'), i.key));
                        // Each alert: Open, Pin/Unpin, Delete, then related info when there is any.
                        let is_pinned = state.pinned.contains_key(&i.id);
                        let sub = Submenu::new(if is_pinned { format!("📌 {title}") } else { title.clone() }, true);
                        let open = MenuItem::new(format!("Open {}", i.key), true, None);
                        actions.push((open.id().clone(), Action::Open(i.id.clone(), url)));
                        sub.set_icon(Some(dot_icon(!state.read.contains_key(&i.id))));
                        let pin = MenuItem::new(if is_pinned { "Unpin" } else { "Pin" }, true, None);
                        actions.push((pin.id().clone(), if is_pinned { Action::Unpin(i.id.clone()) } else { Action::Pin(i.id.clone()) }));
                        let del = MenuItem::new("Delete", true, None);
                        actions.push((del.id().clone(), Action::Delete(i.id.clone())));
                        let _ = sub.append_items(&[&open, &pin, &del]);
                        if is_issue_key(&i.key) {
                            let mm = MenuItem::new("Show mind map…", true, None);
                            actions.push((mm.id().clone(), Action::Map(i.id.clone(), i.key.clone())));
                            let _ = sub.append(&mm);
                        }
                        {
                            if !i.related.is_empty() {
                                let _ = sub.append_items(&[&PredefinedMenuItem::separator(), &MenuItem::new("Related", false, None)]);
                            }
                            for g in &i.related {
                                let gs = Submenu::new(format!("{} ({})", g.label, g.links.len()), true);
                                for l in &g.links {
                                    let li = MenuItem::new(truncate(&l.title, 70), true, None);
                                    links.push((li.id().clone(), l.url.clone()));
                                    let _ = gs.append(&li);
                                }
                                let _ = sub.append(&gs);
                            }
                        }
                        if is_pinned { let _ = pinned_group.append(&sub); pinned_n += 1; continue; }
                        match groups.iter().find(|(r, _)| r == &i.reason) {
                            Some((_, s)) => { let _ = s.append(&sub); }
                            None => { let s = Submenu::new(&i.reason, true); let _ = s.append(&sub); groups.push((i.reason.clone(), s)); }
                        }
                    }
                    let unread_in = |f: &dyn Fn(&Item) -> bool| items.iter().any(|i| f(i) && !state.read.contains_key(&i.id));
                    if pinned_n > 0 {
                        pinned_group.set_text(format!("Pinned ({pinned_n})"));
                        pinned_group.set_icon(Some(dot_icon(unread_in(&|i| state.pinned.contains_key(&i.id)))));
                        let _ = menu.append_items(&[&pinned_group, &PredefinedMenuItem::separator()]);
                    }
                    for (r, s) in &groups {
                        let n = items.iter().filter(|i| &i.reason == r && !state.pinned.contains_key(&i.id)).count();
                        s.set_text(format!("{r} ({n})"));
                        s.set_icon(Some(dot_icon(unread_in(&|i| &i.reason == r && !state.pinned.contains_key(&i.id)))));
                        let _ = menu.append(s);
                    }
                }
                let who = creds.lock().unwrap().as_ref().map(|c| c.site.trim_start_matches("https://").to_string()).unwrap_or_default();
                let unread = items.iter().any(|i| !state.read.contains_key(&i.id));
                if unread { let _ = menu.append_items(&[&PredefinedMenuItem::separator(), &clear_dots]); }
                let _ = menu.append_items(&[&PredefinedMenuItem::separator(), &check_now, &map_for, &filters_menu, &prefs_item, &help_item, &PredefinedMenuItem::separator(), &MenuItem::new(format!("Site: {who}"), false, None), &switch_site, &sign_out, &quit]);
                alerting = unread;
                current_ids = items.iter().map(|i| i.id.clone()).collect();
                set_menu(&tray, menu, alerting, format!("Jiraffe: {} item(s)", items.len()));
            }
            tao::event::Event::WindowEvent { window_id, event: tao::event::WindowEvent::CloseRequested, .. } => {
                maps.remove(&window_id);
                if help.as_ref().is_some_and(|(w, _)| w.id() == window_id) { help = None; }
            }
            tao::event::Event::UserEvent(UserEvent::MapOpen(url)) => {
                eprintln!("{} map open: {url}", stamp());
                if let Err(e) = open::that(&url) { eprintln!("{} map open failed: {e}", stamp()); }
            }
            tao::event::Event::UserEvent(UserEvent::MapIpc(window_id, raw)) => {
                let Ok(msg) = serde_json::from_str::<MapMsg>(&raw) else { eprintln!("{} map: bad message", stamp()); return };
                eprintln!("{} map message: {}{}", stamp(), msg.kind, if msg.key.is_empty() { String::new() } else { format!(" {}", msg.key) });
                let Some(m) = maps.get(&window_id) else { return };
                let c = creds.lock().unwrap().clone();
                match msg.kind.as_str() {
                    "ready" => if let Some(c) = c { fetch_map(c, window_id, m.key.clone(), proxy.clone()); },
                    "expand" if is_issue_key(&msg.key) => if let Some(c) = c { fetch_map(c, window_id, msg.key, proxy.clone()); },
                    "map" if is_issue_key(&msg.key) => {
                        if let Some(existing) = maps.values().find(|w| w.key == msg.key) { existing.window.set_focus(); }
                        else if let Some(w) = open_map_window(elwt, &msg.key, &proxy) { maps.insert(w.window.id(), w); }
                    }
                    "copy" if msg.url.starts_with("https://") => {
                        // Copy to the clipboard with the system's own tool.
                        #[cfg(target_os = "macos")]
                        if let Ok(mut child) = std::process::Command::new("pbcopy").stdin(std::process::Stdio::piped()).spawn() {
                            use std::io::Write;
                            if let Some(stdin) = child.stdin.as_mut() { let _ = stdin.write_all(msg.url.as_bytes()); }
                            let _ = child.wait();
                        }
                    }
                    "open" if msg.url.starts_with("https://") => {
                        eprintln!("{} map open: {}", stamp(), msg.url);
                        let _ = open::that(&msg.url);
                    }
                    "png" => {
                        use base64::Engine;
                        if let Ok(bytes) = base64::engine::general_purpose::STANDARD.decode(msg.data.as_bytes()) {
                            let path = std::path::PathBuf::from(std::env::var("HOME").unwrap_or_default())
                                .join("Desktop").join(format!("{}-mind-map.png", m.key));
                            match std::fs::write(&path, bytes) {
                                Ok(()) => { notify("Jiraffe", &format!("Saved {}", path.display())); let _ = open::that(&path); }
                                Err(e) => notify("Jiraffe: couldn't save the picture", &e.to_string()),
                            }
                        }
                    }
                    _ => {}
                }
            }
            tao::event::Event::UserEvent(UserEvent::MapData(window_id, key, body)) => {
                if let Some(m) = maps.get(&window_id) {
                    let key_js = serde_json::to_string(&key).unwrap();
                    let body_js = if serde_json::from_str::<serde_json::Value>(&body).is_ok() { body } else { serde_json::json!({ "error": "Unexpected answer from Jiraffe." }).to_string() };
                    let _ = m.view.evaluate_script(&format!("window.jiraffeMap({key_js}, {body_js});"));
                }
            }
            tao::event::Event::UserEvent(UserEvent::Filters(list)) => {
                // Rebuild "My JQL filters": one entry per filter (click to edit), then "New filter…".
                for (mi, _) in filter_items.drain(..) { let _ = filters_menu.remove(&mi); }
                for (i, f) in list.iter().enumerate() {
                    let mi = MenuItem::new(format!("{}…", truncate(&f.name, 40)), true, None);
                    let _ = filters_menu.insert(&mi, i);
                    filter_items.push((mi, f.id.clone()));
                }
                if !list.is_empty() { let _ = wake.send(()); }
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
                        let (p, c2) = (proxy.clone(), c.clone());
                        std::thread::spawn(move || { if let Ok(l) = get_filters(&c2) { let _ = p.send_event(UserEvent::Filters(l)); } });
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
                eprintln!("{} fetch failed: {e}", stamp());
                if let Some(t) = &tray { let _ = t.set_tooltip(Some(format!("Jiraffe: can't reach Jira ({e})"))); }
            }
            tao::event::Event::UserEvent(UserEvent::Menu(e)) => {
                if e.id == map_for_id {
                    if let Some(key) = ask_issue_key(&prefs.last_map_key) {
                        prefs.last_map_key = key.clone();
                        save_prefs(&prefs);
                        match maps.values().find(|m| m.key == key) {
                            Some(m) => m.window.set_focus(),
                            None => if let Some(m) = open_map_window(elwt, &key, &proxy) { maps.insert(m.window.id(), m); },
                        }
                    }
                } else if e.id == clear_dots_id {
                    let now = stamp();
                    for id in &current_ids { state.read.insert(id.clone(), now); }
                    save_state(&state);
                    if let Some(f) = &last_feed { let _ = proxy.send_event(UserEvent::Feed(f.clone())); }
                } else if e.id == ids.check_now {
                    let _ = wake.send(());
                } else if e.id == ids.help {
                    match &help {
                        Some((w, _)) => w.set_focus(),
                        None => help = open_help_window(elwt, &proxy),
                    }
                } else if e.id == ids.quit {
                    *control_flow = ControlFlow::Exit;
                } else if e.id == ids.sign_in || e.id == ids.switch_site {
                    if !signing_in {
                        let last = load_creds().map(|c| c.site.trim_start_matches("https://").to_string())
                            .filter(|s| !s.is_empty()).unwrap_or_else(|| "one-atlas-eiee.atlassian.net".into());
                        if let Some(site) = ask_site(&last) {
                            let current = broker_url(&site);
                            if let Some(server) = ask_server(&site, &current) {
                                prefs.servers.insert(site.clone(), server);
                                save_prefs(&prefs);
                                signing_in = true;
                                sign_in(proxy.clone(), site);
                            }
                        }
                    }
                } else if e.id == ids.prefs_dialog {
                    let site = creds.lock().unwrap().as_ref().map(|c| c.site.trim_start_matches("https://").trim_end_matches('/').to_string()).unwrap_or_default();
                    if let Some(p) = prefs_dialog(&prefs, &site) { prefs = p; save_prefs(&prefs); }
                    let _ = wake.send(());
                } else if let Some((_, a)) = actions.iter().find(|(id, _)| *id == e.id) {
                    let read_id = match a { Action::Pin(id) | Action::Unpin(id) | Action::Delete(id) | Action::Map(id, _) | Action::Open(id, _) => id.clone() };
                    state.read.insert(read_id, stamp());
                    match a {
                        Action::Open(_, url) => { let _ = open::that(url); }
                        Action::Pin(id) => {
                            let item = last_feed.as_ref().and_then(|f| f.items.iter().find(|i| &i.id == id).cloned());
                            if let Some(i) = item { state.pinned.insert(id.clone(), i); }
                        }
                        Action::Unpin(id) => { state.pinned.remove(id); }
                        Action::Delete(id) => { state.pinned.remove(id); state.deleted.insert(id.clone(), stamp()); }
                        Action::Map(_, key) => {
                            // Reuse an open window for the same issue.
                            match maps.values().find(|m| &m.key == key) {
                                Some(m) => m.window.set_focus(),
                                None => if let Some(m) = open_map_window(elwt, key, &proxy) { maps.insert(m.window.id(), m); },
                            }
                        }
                    }
                    save_state(&state);
                    if let Some(f) = &last_feed { let _ = proxy.send_event(UserEvent::Feed(f.clone())); }
                } else if e.id == new_filter_id || filter_items.iter().any(|(mi, _)| *mi.id() == e.id) {
                    let editing = filter_items.iter().find(|(mi, _)| *mi.id() == e.id).map(|(_, f)| f.clone());
                    if let Some(c) = creds.lock().unwrap().clone() { edit_filter(c, editing, proxy.clone()); }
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
    eprintln!("{} notify: {title}", stamp());
    // On macOS, notify-rust reports success but shows no banner for an unbundled binary,
    // so post through the system's own notification command instead.
    #[cfg(target_os = "macos")]
    {
        let q = |s: &str| format!("\"{}\"", s.replace('\\', "\\\\").replace('"', "\\\""));
        let _ = std::process::Command::new("osascript")
            .arg("-e").arg(format!("display notification {} with title {}", q(body), q(title))).status();
    }
    #[cfg(not(target_os = "macos"))]
    let _ = notify_rust::Notification::new().summary(title).body(body).show();
}

fn truncate(s: &str, n: usize) -> String {
    if s.chars().count() <= n { s.to_string() } else { s.chars().take(n).collect::<String>() + "…" }
}

fn stamp() -> u64 { std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0) }
