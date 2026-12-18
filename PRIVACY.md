# Privacy Policy — PageOps Screenshot (Chrome Extension)

Last updated: 2026-12-18

This policy covers the PageOps Screenshot Chrome extension. The same text is published at
`docs/privacy.html` (the URL to use in the Chrome Web Store listing).

## Summary

- Visible-area, full-page and element screenshots are captured and stitched **inside your browser** and are **never uploaded**.
- Page URLs and capture options are sent to PageOps only when **you** start a cloud capture — full
  page, element, or batch (one job per URL). Polling one of those jobs sends only its job ID, and
  **Test connection** sends only your API key.
- No analytics, no telemetry, no ads, no remote code, no third-party scripts.

## What the extension processes

| Data | Where it goes | Why |
|---|---|---|
| Local screenshot (PNG) — visible area, full page, element | Stays on your device | Capture, preview, download, clipboard, poster/watermark export |
| Page URL and capture options (`fullPage`, `waitUntil`, `delayMs`, `viewport`, `device`, `colorScheme`, `autoScroll`, `selector`) | `https://api.page-ops.com` — only for the cloud capture you start (cloud full page, cloud element or batch) | Runs the screenshot job on the PageOps cloud browser (one job per URL in a batch) |
| Job status (`GET /screenshots/{jobId}`) and connection test (`GET /webhook-endpoints`) | `https://api.page-ops.com` | Polls a job you started until it finishes / verifies the key; carries the job ID and your API key only — never page content or screenshots |
| Manual headers / cookies, only if you paste them | `https://api.page-ops.com`, only with the capture or batch you start | Capture pages that need a target-site token or session; never written to storage, redacted in the activity log |
| API key | `chrome.storage.sync` (your Chrome profile) | Authenticates requests to the PageOps API |
| Capture history (last 20 PNGs) | IndexedDB in your browser profile | Lets you re-open, re-download and re-export recent captures |
| Activity log (last 50 API calls) | `chrome.storage.local` in your browser profile | Shows status codes, timings, job IDs and error codes; copyable as cURL |
| Batch progress (last batch: URLs, status, job IDs, result URLs) | `chrome.storage.session` in your browser profile | Restores the batch list and resumes job polling after you reopen the page; dropped by "Clear results" or when Chrome closes — never contains headers/cookies |
| Capture presets (up to 5) | `chrome.storage.sync` | Reuse capture options; presets never contain your API key |

Cloud captures are performed by the PageOps API under the
[PageOps Privacy Policy](https://app.page-ops.com/en-US/privacy). Page URLs processed by the API are
subject to your PageOps account's retention settings (screenshot results are kept for 7 days).

## What the extension never does

- It never uploads local screenshots, history, presets or the activity log.
- It never reads your browser cookies or browsing history; only header/cookie values you paste
  yourself are sent, together with the capture you start.
- It never injects remote code; all scripts ship inside the extension package.
- It does not request the `tabs`, `cookies`, `history` or `<all_urls>` permissions.
  The element picker is injected only into the active tab, only after you click the extension.

## Permissions and their purpose

| Permission | Purpose |
|---|---|
| `activeTab` | Capture the current tab / inject the picker after an explicit click |
| `scripting` | Inject the element picker and the local capture helper (scroll, hide fixed headers, restore the page); read the page's device pixel ratio |
| `storage` | Save the API key, presets and activity log in your Chrome profile |
| `clipboardWrite` | Copy PNG / data URL / cURL to the clipboard |
| `downloads` | Save the screenshot files you ask for. Result URLs live on a signed storage host without CORS headers, so files are passed to Chrome's download manager; the extension never reads your download history |
| `https://api.page-ops.com/*` | The only host the extension can contact |

## Removing your data

- API key: clear it in the extension's Settings page.
- History and activity log: "Clear" buttons in the popup (history) and Settings (activity log), or
  remove the extension — Chrome deletes its local storage with it.
- Server-side data: delete screenshots from your PageOps dashboard or contact support.

## Contact

Questions about this policy: helpdesk@page-ops.com
