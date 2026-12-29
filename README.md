# Real Security Lab

Loads your own website in a fresh, isolated browser profile on a timer and records what was actually observed.

## Status

| Part | State |
|---|---|
| Core: sessions, eight monitors, timers, SQLite, comparisons, JSON/CSV export | Tested in headless Chromium |
| User interface | Tested in Chromium against the real engine |
| Windows app (Electron) and installer | Built and smoke-tested by GitHub Actions; check the Actions tab for the latest result |
| PDF export, built-in browser layout | Needs a manual check on Windows |
| ZAP integration | Tested against a stand-in, not a real ZAP |
| GA4 guard | Tested for blocking; delivery to a real property not yet checked |
| Android APK | **Not built yet** |

## Install on Windows

1. Open the repository's **Actions** tab, then the latest successful **Windows build**.
2. Download the `RealSecurityLab-windows` artifact and unzip it.
3. Run the installer. It is unsigned, so SmartScreen warns you: choose **More info > Run anyway**.

A tag such as `v0.1.0` also publishes a GitHub Release. To sign release builds, add the repository secrets `WIN_CSC_LINK` (base64 .pfx) and `WIN_CSC_KEY_PASSWORD`.

## Run from source

Needs Node.js 24.

```
npm install
npx playwright install chromium   # only for tests
npm test
npm start
```

## Use

1. Enter your site's URL.
2. For a public site, open **Verify > Show verification token** and do any one of: add the meta tag to your homepage `<head>`, add the token as a DNS TXT record on the domain, or publish it at `/.well-known/rsl-verify.txt`. Monitoring will not start without it. Local and private-network addresses are exempt.
3. Enter the measurement ID of a **GA4 testing property**.
4. Set the session timer (60 s or more) and any module timers (0 = once per session; otherwise 10 s or more), then **Start**.

## What the results mean

| Module | What is observed |
|---|---|
| IP Address | Egress address reported by the IP endpoint (default api.ipify.org, a third party) |
| Cookies / Visitor ID | Cookie and localStorage names with hashed values, plus the GA client ID |
| Device Fingerprint | Canvas hash, WebGL, screen, CPU, memory, time zone |
| Browser Information | User agent, brands, languages; window size is recorded but not compared |
| Operating System | Values from the host and the browser |
| User Behaviour | Scripted scroll and clicks on your CSS selectors |
| Device Type | Classification from the user agent |
| Geographic Location | Off by default. Electron often has no location provider on desktop, so expect "unavailable" |

Changes are reported only between successful readings. Nothing is spoofed or rotated.

## Analytics safety

- GA4 hits for any other measurement ID are blocked. With no ID set, all are blocked.
- Allowed hits are flagged `debug_mode` and `traffic_type=internal`.
- Every page request carries `RSL-Test/<session id>` in the User-Agent, so you can match your server logs.
- Other trackers on your site (ads pixels, other vendors, custom server-side endpoints) are **not** blocked.
- DebugView has no API, so confirm arrival there yourself.

## OWASP ZAP

Run ZAP locally with its API enabled, then use **Verify > Run passive check**. ZAP requests the URL once and reports passive alerts. No spider or active scan runs.

## Data

History is stored in `lab.sqlite` in the app's user data folder. It holds your IP address and, if enabled, approximate location, so treat exports as private. The ZAP API key is not saved.
