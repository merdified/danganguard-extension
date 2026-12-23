# Privacy Policy — danganguard

**danganguard** processes all media **100% locally** on your device. Zero generative AI, zero cloud uploads, and never reads your DMs or X login/cookies (`credentials: "omit"`).

## What data is processed
- **Images and video frames on X.com (`x.com` / `twitter.com`):** Screened locally in your browser using ONNX Runtime Web (WebGPU or multi-threaded WASM). No images, frames, browsing history, or account handles are sent automatically to any third-party or developer server.
- **Model weights:** On first run, the extension downloads the ONNX model file directly from Hugging Face (`merdified/danganguard`), verifies its SHA-256 checksum, and caches it locally in browser Cache Storage.
- **Persistent score cache:** Recent media scores are cached locally in IndexedDB so previously screened posts don't have to be re-scored across restarts. The cache automatically invalidates when a model file is updated.
- **Update check:** Periodically (or when you click **Check now**), the extension queries the public GitHub Releases API for `merdified/danganguard-extension` to check if a newer version is available.
- **Settings, keyword filters, trusted handles & local block counter:** Stored locally in `chrome.storage.local` on your device. Keyword matching (tweets, Today’s News, What’s happening, Explore tabs, Search autocomplete/results/media, Who to follow, profile headers/banners/`/media`, author names & `@usernames`, English & Japanese presets) and opt-in profile icon screening run 100% locally in your browser.
- **Opt-in false-positive / missed-spoiler reports:** Nothing is ever uploaded unless you explicitly click **Not a spoiler** or **Missed spoiler** on a post. When the reporting service is configured, clicking Report sends `{ verdict, tweet_url, media_url, media_key, kind, score, threshold, model_id, backend, ext_version }` to our Cloudflare Worker + D1 endpoint (rate-limited with daily salted SHA-256 IP hashing; raw IPs are never stored). Clicking **Undo** removes your report.
- **Experimental Desktop Companion App permission:** `127.0.0.1` / `localhost` access is not requested on install. It is only requested if you explicitly enable **Desktop Companion App** under Advanced so the extension can communicate with your local companion process, and it is revoked when turned off.

## Telemetry & Analytics
danganguard includes **no passive analytics, no background telemetry, no tracking pixels, and no remote logging**.
