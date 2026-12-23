# danganguard Privacy Policy

danganguard processes all media locally on your device. It uses no generative AI, uploads no media to the cloud, and never reads your DMs or X login cookies (`credentials: "omit"`).

## What data is processed
- **Images and video frames on X.com (`x.com` / `twitter.com`):** screened locally in your browser with ONNX Runtime Web (WebGPU or multi-threaded WASM). No images, frames, browsing history, or account handles are sent to any third-party or developer server.
- **Model weights:** on first run, the extension downloads the ONNX model file directly from Hugging Face (`merdified/danganguard`), verifies its SHA-256 checksum, and caches it locally in browser storage.
- **Persistent score cache:** recent media scores are cached locally in IndexedDB so previously screened posts aren't re-scored across restarts. The cache clears automatically when a model file changes.
- **Update check:** periodically (or when you click **Check now**), the extension queries the public GitHub Releases API for `merdified/danganguard-extension` to check for a newer version.
- **Settings, keyword filters, trusted handles, and local block counter:** stored locally in `chrome.storage.local` on your device. Keyword matching (tweets, Today's News, What's happening, Explore tabs, Search autocomplete/results/media, Who to follow, profile headers/banners/`/media`, author names and `@usernames`, English and Japanese presets) and opt-in profile icon screening run locally in your browser.
- **Opt-in false-positive / missed-spoiler reports:** nothing is uploaded unless you click **Not a spoiler** or **Missed spoiler** on a post. Clicking Report sends `{ verdict, tweet_url, media_url, media_key, kind, score, threshold, model_id, backend, ext_version }` to our Cloudflare Worker + D1 endpoint (rate-limited with a daily salted SHA-256 hash of your IP; raw IPs are never stored). Clicking **Undo** deletes your report.
- **Experimental Desktop Companion App permission:** `127.0.0.1` / `localhost` access is not requested on install. The extension only asks for it if you turn on **Desktop Companion App** under Extras so it can talk to your local companion process, and revokes it when turned off.

## Telemetry
danganguard has no analytics, telemetry, tracking pixels, or remote logging.
