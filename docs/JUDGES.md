# Jiraffe: guide for judges

Jiraffe is a Mac menu bar app with a Forge backend. It stays quiet until a Jira or Confluence item needs you, then shows a notification and a red dot on the giraffe.

**You need:** a Mac with macOS 12 or later, and an Atlassian Cloud site where you are an admin. A free site works. Setup takes about 10 minutes.

## 1. Install the Forge app (2 minutes)

1. Open the **[installation link](https://developer.atlassian.com/console/install/f36243e8-874b-427c-8d20-cb4ae07b05ab?signature=AYABeJQwddOiztf4qFbz6RzumJwAAAADAAdhd3Mta21zAEthcm46YXdzOmttczp1cy13ZXN0LTI6NzA5NTg3ODM1MjQzOmtleS83MDVlZDY3MC1mNTdjLTQxYjUtOWY5Yi1lM2YyZGNjMTQ2ZTcAuAECAQB4CxqLTo9l4lqXuFjNim1xJM%2Bp%2F3TVP9xHS2BrU5DRRucBbLb5dlVjDY8onxd441Yj1QAAAH4wfAYJKoZIhvcNAQcGoG8wbQIBADBoBgkqhkiG9w0BBwEwHgYJYIZIAWUDBAEuMBEEDGZRigUoTBvDCUbptQIBEIA7oDvmEZyP15pYuNd1MiMB0X04C%2BaXN4wq%2BpkVlkiLTcX2OA5tUoQ2zjAzKq6r7JFqEDiyhWg%2FdeLleswAB2F3cy1rbXMAS2Fybjphd3M6a21zOmV1LXdlc3QtMTo3MDk1ODc4MzUyNDM6a2V5LzQ2MzBjZTZiLTAwYzMtNGRlMi04NzdiLTYyN2UyMDYwZTVjYwC4AQICAHi9bVMAkme4qVQX1fQHo6ePw3H40A7cGfz7yrmSfBWMXgGkfvuMFneQRM0sXymrFWHoAAAAfjB8BgkqhkiG9w0BBwagbzBtAgEAMGgGCSqGSIb3DQEHATAeBglghkgBZQMEAS4wEQQM9LvZ8Hw4%2B6Gx0dyVAgEQgDuLQglQ6d%2F%2BCqDoJUVDFGlhwP9VNLj8XFxp%2BJGrgfWMyYIqFYXo6yZK1dPhjZiBT6nGvlujkN6JVW8GWgAHYXdzLWttcwBLYXJuOmF3czprbXM6dXMtZWFzdC0xOjcwOTU4NzgzNTI0MzprZXkvNmMxMjBiYTAtNGNkNS00OTg1LWI4MmUtNDBhMDQ5NTJjYzU3ALgBAgIAeDYASx0XCjkny4iLV6vz%2BKtEGSGT6kdt0QRpkn6D%2FlVEAUHBlOtwXCmWtVi9OLwYBiMAAAB%2BMHwGCSqGSIb3DQEHBqBvMG0CAQAwaAYJKoZIhvcNAQcBMB4GCWCGSAFlAwQBLjARBAykMVXWKRFqmLhGEP8CARCAO%2Bu7pFpplw1Fp%2BVKCrdlx%2FzS77QxiqMVtDEoLzu%2BAQIubqr3TsVXVqnBkiDipkC6W4NOzI0ENZiiSUmrAgAAAAAMAAAQAAAAAAAAAAAAAAAAALJ6V9QUP14wvGz4MADCwcr%2F%2F%2F%2F%2FAAAAAQAAAAAAAAAAAAAAAQAAADKwAqbxgBPXRBPn3jcGM%2BfAkD95kqlyrzWdQ80lWjprlvzi6MmgFVdWVEguv2qlerSTvg2uyRRKbDOJE1njRXFfv%2FU%3D&product=jira&product=ecosystem&product=confluence&product=compass)**
2. Choose your site and install Jiraffe on **Jira**. To try Confluence mention alerts, install it on **Confluence** too.
3. Approve the permissions. Jiraffe reads issues, comments, users and Confluence pages, and Teamwork Graph data for pull requests and goals. It never writes to your site.

## 2. Copy the server address (1 minute)

1. In Jira, open **Settings (⚙) › Apps**.
2. In the sidebar, open **Jiraffe settings**.
3. Select the address shown there and copy it with ⌘C. It starts with `https://`.

## 3. Install the Mac app (2 minutes)

1. Download **[Jiraffe-0.1.0.dmg](https://github.com/saimatam/jiraffe/releases/download/v0.1.0/Jiraffe-0.1.0.dmg)**. It is signed with a Developer ID and notarised by Apple.
2. Open it, drag **Jiraffe** onto **Applications**, then open Jiraffe from Applications.
3. A yellow giraffe appears in the menu bar. Jiraffe has no Dock icon or window.

## 4. Sign in (2 minutes)

1. Click the giraffe and choose **Sign in…**.
2. Type your site name, for example `acme` or `acme.atlassian.net`.
3. Paste the server address from step 2.
4. Your browser opens Jira and shows a code such as `ABCD-1234`. Check it matches the code in Jiraffe's menu, then click **Approve**.
5. When macOS asks:
   - click **Allow** for notifications;
   - enter your Mac password and click **Always Allow** for the keychain.

Jiraffe says **Signed in** and starts checking. It checks every 5 minutes by default. Choose **Check now** at any time to check straight away.

## 5. Sample scenario (5 minutes)

Use any Jira project. Choose **Check now** after each step instead of waiting.

1. **An alert:** create an issue, assign it to yourself, set priority **Highest** and a due date of tomorrow.
   - The giraffe nods and a notification appears.
   - In the menu, the issue appears under *High priority on me* and *Due within 2 days*, each with a red dot.
2. **Pin, delete and unread dots:** open the alert's submenu and choose **Open**. The issue opens in Jira and its red dot clears. Also try:
   - **Pin**, which keeps the alert at the top;
   - **Delete**;
   - **Clear all dots**.
3. **Link a second issue:** create another issue and link it to the first with **blocks** (the new issue blocks the first). This gives the mind map something to show in the next step.
4. **The mind map:** choose **Show mind map for…** and enter the first issue's key.
   - The issue sits in the centre, with branches for parent, child issues, linked issues, Confluence pages, pull requests and goals.
   - Empty branches are greyed out, with the reason.
   - Click a node for its menu: **Open**, **Show its mind map here**, **Open in a new window** or **Copy link**.
   - Drag to pan, scroll to zoom, and try **Find** and **Save PNG…**.
5. **A custom JQL filter:** choose **JQL filters › New filter…**.
   - Build a query with the drop-downs, for example *Status = To Do* AND *Priority = Highest*, using groups for AND or OR.
   - Save it. Matching issues appear as alerts under the filter's name.
6. **Preferences:** choose **Preferences…** to:
   - turn alert types on or off;
   - change how often Jiraffe checks;
   - set how long alerts are kept;
   - turn off the nod animation.
7. **Help:** choose **Help…** for the full user guide. It's searchable: press ⌘F and type, for example, *mind map*.

**Optional, with a second user:** Jiraffe ignores changes you make yourself, so these need another person on the site.
- **Related-work alert:** have them move the blocking issue from step 3 to **Done**. At the next check, an alert reads *"Unblocked: KEY-2 is Done"* under your issue.
- **Jira mention:** have them @mention you in a Jira comment. A *Mentioned in Jira* alert appears at the next check.
- **Confluence mention:** have them @mention you on a Confluence page.
- **Teamwork Graph:** if GitHub, Bitbucket or GitLab is connected to your site, a branch or pull request named after an issue key (e.g. `KEY-1-fix`) appears in that issue's **Pull requests** branch. Clicking ↗ opens the repository's pull requests filtered by the key.

## Troubleshooting

- **Nothing happens after signing in:** a keychain prompt may be hidden behind other windows. Click **Always Allow** on it.
- **"That isn't a Jiraffe server address":** copy the address again from **Jiraffe settings**. It must start with `https://`.
- **No banners:** check **System Settings › Notifications** and allow notifications for Script Editor. Jiraffe shows banners through macOS scripting.
- **Logs:** `~/Library/Logs/jiraffe.log`

**Contact:** saimatam@gmail.com
