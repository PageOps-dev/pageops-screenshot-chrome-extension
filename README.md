# PageOps Screenshot (Chrome Extension)

A Manifest V3 extension that makes the **PageOps Screenshot API** discoverable: the visible-area
capture is free and fully local, and so are full-page and element captures — they are stitched in your
browser. Cloud full page, cloud element and batch captures run on the PageOps API with your
own API key.

- Pure vanilla JS, no build step, no third-party libraries, no telemetry.
- All user-facing copy is English, dark UI (`#020617` background, slate text), popup width 360px.
- Privacy policy: [docs/privacy.html](docs/privacy.html) (repo copy in [PRIVACY.md](PRIVACY.md)).
- Licence: MIT ([LICENSE](LICENSE)).

## Install

1. Open `chrome://extensions`.
2. Enable **Developer mode** (top-right).
3. Click **Load unpacked** and select this folder (`PageOpsChromeExtension`).
4. Pin the extension, open any `http(s)` page, click the toolbar icon.

No key is needed for the free features. For cloud captures open **Settings** (gear icon in the popup)
and paste your API key — get one at
[app.page-ops.com/register](https://app.page-ops.com/register?utm_source=chrome-ext&utm_medium=options-page).

## Files

```
manifest.json      MV3 manifest
background.js      Service worker: API calls, local element capture, activity log, picker injection
api.js             Shared constants/helpers (URLs, error mapping, presets, PNG tEXt, cURL, downloads)
capturePage.js     Injected helper: scroll steps, hide fixed headers, restore page (used by local capture)
localCapture.js    Local full-page/element engine: frame capture, stitching, cropping (popup + worker)
history.js         IndexedDB history shared by popup, worker and result page (last 20 captures)
render.js          Canvas compositing: poster templates + watermark (vanilla, no deps)
popup.html/js      Free-local group, Cloud group, options + presets, export/watermark, history, status bar
batch.html/js      Batch URLs (max 20, concurrency 3, 429 back-off), manual headers/cookies, result downloads
options.html/js    API key storage (masked), Test connection, activity log, register CTA
result.html/js     Cloud job polling (60s timeout) and local capture viewer, copy/download/open
icons/             icon16|32|48|128 (pageops.png) and icon-dark16|32|48|128 (pageops.dark.png)
docs/              Landing page and privacy policy for the Chrome Web Store listing
PRIVACY.md         Privacy policy (markdown copy of docs/privacy.html)
LICENSE            MIT
.github/workflows/ release.yml — zip + GitHub Release on v* tags
```

## Feature → local vs API

| Feature | Where it runs | Notes |
|---|---|---|
| **Capture Visible Area** | **Local** (`chrome.tabs.captureVisibleTab`) | Opening the toolbar icon captures right away (http(s) pages only); the **Visible** button re-captures. PNG preview + resolution + file size; Download PNG / Copy to clipboard. Nothing is uploaded, no quota consumed. |
| **Export as poster** | **Local** (Canvas) | Instagram 1080×1350, Story 1080×1920, Facebook ad 1200×628, X card 1200×675, Trust badge 800×800. Optional title/subtitle, accent colour, background style, and a **Show PageOps branding line** toggle (on by default, free to turn off). Long text is truncated, never overflows. |
| **Watermark** | **Local** (Canvas) | Text watermark, 5 positions, adjustable opacity; applied to the plain PNG and to poster exports. |
| **Copy as code** | **Local** | Copies the screenshot as a data URL, an `<img>` tag, or a CSS `background-image`. |
| **Download naming** | **Local** | `domain-path-template-timestamp.png`. |
| **Capture presets** | **Local** (`chrome.storage.sync`) | Up to 5 named sets of capture options (waitUntil, delayMs, viewport, device, colorScheme, autoScroll, fullPage). Loading a preset fills the options form. Presets never store the API key. |
| **Recent captures** | **Local** (IndexedDB) | Last 20 captures (visible area, local full page, local element): thumbnail, resolution, source, size, relative time. **Load** puts one back into the export panel (re-export with any template/watermark), **PNG** re-downloads it, **Delete** / **Clear all** remove entries. |
| **Activity log** | **Local** (`chrome.storage.local`) | Last 50 `createJob` / `getJob` / `testConnection` calls: HTTP status, duration in ms, job ID, error code. **Copy cURL** builds a runnable command with `$PAGEOPS_API_KEY` instead of your key. |
| **PNG metadata** | **Local** | Local downloads carry `tEXt` chunks `PageOps.URL`, `PageOps.Viewport`, `PageOps.DPR`, `PageOps.Captured` (ISO timestamp). Written by the extension with its own CRC32 implementation — no dependency, no network. |
| **Full page** | **Local** (`tabs.captureVisibleTab` + Canvas) | Injects an in-page helper, hides fixed/sticky elements, warms up lazy loading, then scrolls and stitches frames. Restores scroll position and hidden elements even if the popup is closed (8s watchdog). Pages taller than 30,000px are truncated with a note; nested-scroll pages are routed to Cloud. |
| **Element** | **Local** | Picker overlay returns a page-coordinate rect; one-frame crop when it fits the viewport, otherwise full-page stitch then crop. Opens the result in a result tab and stores it in local history. |
| **Cloud full page** | **Cloud API** `POST /api/v1/screenshots` (`fullPage: true`) | Async job, popup opens a result tab that polls `GET /api/v1/screenshots/{jobId}`. Handles nested scroll, login walls and very long pages. |
| **Cloud element** | **Cloud API** (`selector` + `fullPage: false`) | Injects a picker overlay into the page; on click it resolves a CSS selector and starts the job. Result opens in a tab. |
| **Batch URLs** | **Cloud API** (opened from the popup) | Up to 20 URLs, 3 jobs in flight, per-URL polling (120s), automatic back-off on HTTP 429 (1s → 2s → 4s → 8s). Each row shows status, job ID, thumbnail, and **Copy URL / Download / Open**. Progress is mirrored to `chrome.storage.session` (URLs, status, job IDs, result URLs only — never headers/cookies), so reopening the page restores the list and resumes polling for jobs that already have an ID. **Download all** saves every completed result with numbered names; **Clear results** drops the saved state. |
| **Manual headers / cookies** | **Cloud API** request body | Paste headers as a JSON object and cookies as Cookie-header text, a JSON object or the API's `cookies[]` array. `Authorization`, `Host`, `Content-Length` and `Connection` are ignored (the PageOps key is always the auth header). Values live only in the form — never in presets, history or the activity log. |
| **Options form** (waitUntil, delayMs, viewport, device, colorScheme, autoScroll, fullPage) | **Cloud API** request body | Field names follow the public API docs. |
| **API key settings** | Local storage + `GET /api/v1/webhook-endpoints` (401/200 check) | Key kept in `chrome.storage.sync`. |
| **Status bar** | Local | “API key configured” / “No API key — Get one free →”. |

### Local capture details

- Resolution shown as `1440 × 900`, size shown from the PNG data URL byte length.
- Local full page / element run entirely in Chrome: `chrome.tabs.captureVisibleTab` (about two frames
  per second) driven by `scripting.executeScript` scroll steps, then stitched on a Canvas. Nothing is
  uploaded; network calls only happen for the entries in the **Cloud · API** group.
- `chrome://` pages, the Chrome Web Store and PDF viewer cannot be captured by Chrome itself; the
  popup surfaces that as an error message.

### Local data (nothing is uploaded)

| Store | Key | Contents | Limit |
|---|---|---|---|
| `chrome.storage.sync` | `apiKey` | PageOps API key | — |
| `chrome.storage.sync` | `presets` | `{ name, options }[]` — capture parameters only | 5 |
| `chrome.storage.local` | `activityLog` | `{ type, method, path, status, ok, code, ms, jobId, ts }[]` | 50 |
| IndexedDB `pageops-screenshot` → `captures` | `dataUrl, width, height, viewport, dpr, url, title, source, truncated, ts` | 20 newest |
| `chrome.storage.session` | `batchState` | Last batch: `url, status, jobId, resultUrl, error, truncated` + timestamp (never headers/cookies) | 20 |

- IndexedDB is trimmed to the newest 20 entries after every capture.
- Batch progress lives in `chrome.storage.session` and is dropped by **Clear results** or when Chrome
  closes; it never includes manual headers/cookies.
- The API key is never copied into presets, the activity log or PNG metadata.
- Manual headers/cookies entered in the popup or the batch page are kept in the form fields only:
  they are never written to storage, and the activity log records them as `[redacted]`.
- Nothing in this table leaves the browser; only cloud captures — plus their job-status polling and
  the connection test — contact `api.page-ops.com`.

### Cloud capture flow

1. Popup sends `createJob` to the service worker.
2. Worker calls `POST https://api.page-ops.com/api/v1/screenshots` with
   `Authorization: Bearer <apiKey>` and returns `jobId`.
3. `result.html` polls `GET /api/v1/screenshots/{jobId}` every 1.5s.
4. `completed` → thumbnail, result URL, **Copy URL**, **Download image**, **Open in new tab**.
   `truncated` / `maxHeight` (Free plan caps full-page height at 10000px) are shown when present.

The cloud browser fetches the URL anonymously: your cookies and session are not forwarded, so
logged-in pages render as a signed-out visitor. Pass `headers` / `cookies` in the request body if a
protected page must be captured.

## API request body examples

Full page, defaults from the popup form:

```json
{
  "url": "https://example.com/",
  "fullPage": true,
  "autoScroll": true,
  "waitUntil": "domcontentloaded",
  "delayMs": 500,
  "viewport": { "width": 1440, "height": 900 },
  "device": "desktop",
  "colorScheme": "light"
}
```

Element capture (picker output):

```json
{
  "url": "https://example.com/pricing",
  "selector": "#pricing > div:nth-of-type(2)",
  "fullPage": false,
  "autoScroll": true,
  "waitUntil": "networkidle"
}
```

Only options you actually fill in are sent; empty `viewport`, `device`, `colorScheme` and `delayMs`
are omitted so the server defaults apply.

Manual headers / cookies (from the popup or the batch page):

```json
{
  "url": "https://example.com/account",
  "fullPage": false,
  "headers": { "Accept-Language": "en-US,en;q=0.9" },
  "cookies": [
    { "name": "session", "value": "abc123", "domain": "example.com", "path": "/", "secure": true }
  ]
}
```

Cookie-header text (`session=abc123; theme=dark`) and a plain JSON object
(`{"session": "abc123"}`) are converted to that `cookies[]` shape; cookie domains default to the
target page's host, as documented by the API.

## Permissions

| Permission | Why |
|---|---|
| `activeTab` | Capture the current tab, inject the element picker and drive the local full-page scroll only after you click the extension. No broad host access. |
| `scripting` | Inject the picker overlay and the local capture helper (`capturePage.js`); local full page and element captures call it to scroll, hide fixed headers and restore the page. |
| `storage` | `chrome.storage.sync` for the API key, `chrome.storage.session` for pending picker options. |
| `clipboardWrite` | PNG / URL copy buttons. |
| `downloads` | Save cloud results that live on a signed CDN host (Azure/blob URLs) which returns no CORS headers — a `fetch` would fail, so files are handed to Chrome's download manager instead. No download history is read. |
| `host_permissions: https://api.page-ops.com/*` | Only the screenshot API is reachable; no other hosts are granted. |

## Error handling

| Condition | Message shown |
|---|---|
| 401 | “API key rejected — check the key in Settings.” + Open settings |
| 402 | “Monthly quota exceeded” + Upgrade plan link |
| 429 | “Rate limited by PageOps. Try again in a moment.” |
| 400 | Server-provided detail (invalid parameters) |
| Poll > 60s | “Still processing”, job ID copy + **Check again** |
| Job `failed` / `expired` | Server error message / 7-day retention notice |
| Target is localhost / intranet (`*.local`, `10.*`, `192.168.*`, …) | Blocked before a job is created: “Only reachable on your machine” + use the local Visible capture |
| Job fails with `ERR_NAME_NOT_RESOLVED` etc. | “Page not reachable from the cloud” — the cloud browser cannot resolve local/intranet hosts |

## Privacy

- Visible-area screenshots are produced in the browser and never uploaded.
- Cloud captures — cloud full page, cloud element and batch — send the page URL and options to
  `api.page-ops.com` with your key. Job polling sends the job ID; Test connection sends only the key.
- No analytics, no telemetry, no remote code, no third-party scripts.
- Local storage: last 20 captures in IndexedDB, last 50 API calls and up to 5 presets in Chrome
  storage, and the last batch's progress in session storage.
- Full policy: [docs/privacy.html](docs/privacy.html) · [PRIVACY.md](PRIVACY.md).

## Release

`git tag v1.0.0 && git push origin v1.0.0` runs `.github/workflows/release.yml`: it executes
`node --check` on every script, zips the extension (excluding `.github/`, `docs/`, the source icon
PNGs, markdown and `Requirement.txt`) and attaches the zip to the GitHub Release. Manual runs upload
the same zip as a workflow artifact.

## Attribution

Poster template layout and watermark behaviour are derived from the MIT-licensed
[pageops-screenshot-desktop-tool](https://github.com/PageOps-dev/pageops-screenshot-desktop-tool)
(`src/renderer/utils/posterGenerator.ts`), rewritten here as dependency-free browser Canvas code.

## Chrome Web Store checklist

- [ ] **Package**: hit **Actions → Release → Run workflow** (or push a `v*` tag) and upload the zip
      from the GitHub Release — it already excludes `.github/`, `docs/`, source icon PNGs and markdown.
- [ ] **Privacy policy URL**: publish `docs/privacy.html` (GitHub Pages from the `/docs` folder works)
      and use that URL. The page states that local captures never leave the browser and cloud captures
      go to `api.page-ops.com`.
- [ ] **Homepage / support URL**: `docs/index.html` (landing page) or `https://app.page-ops.com`.
- [ ] **Icons**: `icons/icon16|32|48|128.png` are generated from `icons/pageops.png` (trimmed to the mark,
      optically padded, 92–94% fill) and are used by the manifest, toolbar and store listing.
      `icons/icon-dark16|32|48|128.png` come from `icons/pageops.dark.png` (brighter variant) and are
      used only in the dark in-extension headers. The two 256px source files can be left out of the zip.
- [ ] **Store listing screenshots**: 1280×800 or 640×400 PNG/JPEG.
      Suggested shots: popup with the three entries, popped-out options form, result page with a
      full-page capture, settings page with the masked key.
- [ ] **Small promo tile** 440×280 and **marquee** 1400×560 (optional).
- [ ] **Data usage disclosure**: “Screenshots (visible area) are processed locally; page URLs are sent
      to PageOps only when the user runs a cloud capture.” No data sold, no ads.
- [ ] **Single purpose**: “Capture screenshots of web pages.”
- [ ] **Permission justification**: `activeTab`, `scripting`, `storage`, `clipboardWrite`,
      `downloads`, `https://api.page-ops.com/*` — see the table above.
- [ ] **Test instructions for reviewers**: free capture needs no key; cloud capture requires a key,
      so describe the 401/402/429 paths and the async job flow.

## Reference

API parameters follow the public documentation at
`https://app.page-ops.com/en-US/docs/screenshot-api-v1` (create screenshot, get status, error codes).
