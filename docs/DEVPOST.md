# Devpost submission text: Jiraffe

## Project name
Jiraffe

## Tagline
A quiet menu bar giraffe that alerts you only when Jira and Confluence need you.

## Category
Apps for Software Teams

## Bonus prize
Teamwork Graph integration. Jiraffe reads pull requests and goals linked to an issue from Teamwork Graph. They appear:
- in the mind map's **Pull requests** and **Goals** branches;
- in each alert's **Related** submenu.

The video shows this at 1:37.

## Inspiration
Developers lose hours to "checking Jira": refreshing boards and scanning email notifications in case something changed. Most of the time nothing needs them, but the one thing that does gets missed:
- a blocker that was resolved;
- an overdue issue;
- an @mention on a Confluence page.

We wanted Jira to tap us on the shoulder only when it matters, and otherwise stay out of the way.

## What it does
Jiraffe lives in the Mac menu bar as a small yellow giraffe. When something needs you, the giraffe nods, shows a red dot and sends a notification.

**What it alerts you to:**
- issues newly assigned to you, overdue, due within 2 days, or high priority;
- updates on issues you reported;
- @mentions in Jira comments and on Confluence pages;
- **changes to related work:** a blocker reaching Done, a child issue finishing, a linked issue changing status, or a Confluence page linked to your issue being edited;
- **your own JQL filters**, built with drop-downs, groups and AND/OR, with no JQL typing needed.

**Working with alerts:**
- Alerts are grouped by reason, with a red dot on each unread alert.
- You can pin alerts, delete them, clear all dots, and choose how many days alerts are kept.

**The mind map** opens any issue as an interactive map:
- parent, child and linked issues, Confluence pages, pull requests and goals;
- greyed-out branches when nothing is linked, with the reason;
- click an item to open it, or expand it into its own map;
- ↗ opens the full list in Jira or GitHub.

**Other features:**
- Preferences for alert types, check frequency, retention and animation.
- A searchable built-in Help guide.

## How we built it
**On Atlassian (Forge, Node 22):**
- A web trigger serves each user's alert feed, filters and mind map data.
- Event triggers on `avi:jira:mentioned:comment` and `avi:jira:updated:issue` record mentions and related-work changes within seconds.
- Each user's alerts are built with `asUser` impersonation, so people only ever see what they're allowed to see in Jira.
- **Teamwork Graph** (`requestTeamworkGraph`) supplies the pull requests and goals linked to an issue.
- Forge KVS stores per-user filters, related-work maps and pending alerts.
- A UI Kit admin page shows the site's server address. A UI Kit approval page completes sign-in.

**Sign-in:** a device-code flow, like signing in to a TV.
1. The Mac app shows a code.
2. The user approves it on a Forge page inside their own Jira.
3. The app receives a revocable per-device token.

No passwords or API tokens ever touch the Mac.

**On the Mac (Rust):**
- A native menu bar app built with `tray-icon` and `tao`.
- Native macOS dialogs for preferences and the JQL filter editor.
- Mind map and Help windows rendered with `wry`.
- Credentials stored in the macOS Keychain.
- Signed with a Developer ID and notarised by Apple.

## Challenges we ran into
- **Confluence events:** these go to the Confluence installation, which can't see the Jira installation's storage. We detect edits to linked pages by comparing page versions in one batched search instead.
- **Building UI with macOS scripting:** a hand-made window received no clicks when built this way. We rebuilt the filter editor and preferences inside native alert dialogs, with scrolling, nested groups and real checkboxes.
- **Teamwork Graph on new sites:** it can be unavailable. The mind map distinguishes "none linked" from "couldn't check", so an empty branch never misleads.
- **Supporting any Jira site:** every Forge installation has its own address. Admins copy it from a Jiraffe settings page, and the app checks it before saving.

## Accomplishments that we're proud of
- An alert app that's genuinely quiet: it alerts only on what changed and matters, and skips your own edits.
- A mind map that turns an issue's scattered links across Jira, Confluence and code into one picture.
- A JQL builder that non-experts can use.
- A signed, notarised Mac app with secure device sign-in.

## What we learned
- Forge's event triggers and `asUser` impersonation make per-user, permission-respecting alerts possible without storing user credentials.
- Teamwork Graph is a powerful way to connect Jira to code and goals, provided the app handles the cases where it has no data.

## What's next for Jiraffe
- A Windows version: the Rust code is already cross-platform.
- A Marketplace listing.
- Rovo-generated summaries of what changed.
- A global shortcut to open the mind map.
- Alerts for pull request reviews and failed builds via Teamwork Graph.

## Built with
Atlassian Forge, Jira Cloud REST API, Confluence Cloud REST API, Teamwork Graph, Forge KVS, Forge UI Kit, Node.js, Rust, tray-icon, tao, wry, macOS

## Links
- **Installation link:** https://developer.atlassian.com/console/install/f36243e8-874b-427c-8d20-cb4ae07b05ab?signature=AYABeJQwddOiztf4qFbz6RzumJwAAAADAAdhd3Mta21zAEthcm46YXdzOmttczp1cy13ZXN0LTI6NzA5NTg3ODM1MjQzOmtleS83MDVlZDY3MC1mNTdjLTQxYjUtOWY5Yi1lM2YyZGNjMTQ2ZTcAuAECAQB4CxqLTo9l4lqXuFjNim1xJM%2Bp%2F3TVP9xHS2BrU5DRRucBbLb5dlVjDY8onxd441Yj1QAAAH4wfAYJKoZIhvcNAQcGoG8wbQIBADBoBgkqhkiG9w0BBwEwHgYJYIZIAWUDBAEuMBEEDGZRigUoTBvDCUbptQIBEIA7oDvmEZyP15pYuNd1MiMB0X04C%2BaXN4wq%2BpkVlkiLTcX2OA5tUoQ2zjAzKq6r7JFqEDiyhWg%2FdeLleswAB2F3cy1rbXMAS2Fybjphd3M6a21zOmV1LXdlc3QtMTo3MDk1ODc4MzUyNDM6a2V5LzQ2MzBjZTZiLTAwYzMtNGRlMi04NzdiLTYyN2UyMDYwZTVjYwC4AQICAHi9bVMAkme4qVQX1fQHo6ePw3H40A7cGfz7yrmSfBWMXgGkfvuMFneQRM0sXymrFWHoAAAAfjB8BgkqhkiG9w0BBwagbzBtAgEAMGgGCSqGSIb3DQEHATAeBglghkgBZQMEAS4wEQQM9LvZ8Hw4%2B6Gx0dyVAgEQgDuLQglQ6d%2F%2BCqDoJUVDFGlhwP9VNLj8XFxp%2BJGrgfWMyYIqFYXo6yZK1dPhjZiBT6nGvlujkN6JVW8GWgAHYXdzLWttcwBLYXJuOmF3czprbXM6dXMtZWFzdC0xOjcwOTU4NzgzNTI0MzprZXkvNmMxMjBiYTAtNGNkNS00OTg1LWI4MmUtNDBhMDQ5NTJjYzU3ALgBAgIAeDYASx0XCjkny4iLV6vz%2BKtEGSGT6kdt0QRpkn6D%2FlVEAUHBlOtwXCmWtVi9OLwYBiMAAAB%2BMHwGCSqGSIb3DQEHBqBvMG0CAQAwaAYJKoZIhvcNAQcBMB4GCWCGSAFlAwQBLjARBAykMVXWKRFqmLhGEP8CARCAO%2Bu7pFpplw1Fp%2BVKCrdlx%2FzS77QxiqMVtDEoLzu%2BAQIubqr3TsVXVqnBkiDipkC6W4NOzI0ENZiiSUmrAgAAAAAMAAAQAAAAAAAAAAAAAAAAALJ6V9QUP14wvGz4MADCwcr%2F%2F%2F%2F%2FAAAAAQAAAAAAAAAAAAAAAQAAADKwAqbxgBPXRBPn3jcGM%2BfAkD95kqlyrzWdQ80lWjprlvzi6MmgFVdWVEguv2qlerSTvg2uyRRKbDOJE1njRXFfv%2FU%3D&product=jira&product=ecosystem&product=confluence&product=compass
- **Mac app (.dmg):** https://github.com/saimatam/jiraffe/releases/download/v0.1.0/Jiraffe-0.1.0.dmg
- **Source code:** https://github.com/saimatam/jiraffe
- **Demo video:** https://youtu.be/dhe5CUHCGHw
- **Testing instructions:** https://github.com/saimatam/jiraffe/blob/main/docs/JUDGES.md
