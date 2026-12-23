# Privacy Policy — danganguard

**danganguard** processes all media **100% locally** on your device.

## What data is processed
- **Images and video frames on X.com (`x.com` / `twitter.com`):** Screened locally in your browser using ONNX Runtime Web (WebGPU or WASM), or via your own optional local server (`127.0.0.1:8765`) if you explicitly enable it under **Advanced**. No images, frames, browsing history, or account handles are sent to any third-party or developer server.
- **Model weights:** On first run, the extension downloads the ONNX model file directly from Hugging Face (`merdified/danganguard`), verifies its SHA-256 checksum, and stores it locally in browser Cache Storage.
- **Update check:** Periodically (or when you click **Check now**), the extension queries the public GitHub Releases API for `merdified/danganguard-extension` to check if a newer version is available.
- **Settings, keyword filters, trusted handles & local block counter:** Stored locally in `chrome.storage.local` on your device. Keyword matching runs 100% locally in your browser.
- **False-positive / missed-spoiler reports:** Stored only locally in `chrome.storage.local` unless you manually click **Export reports** and choose to share the exported `.jsonl` file yourself (or explicitly enable `--allow-feedback` on your own local server).

## Telemetry & Analytics
danganguard includes **no analytics, no telemetry, no tracking pixels, and no remote logging**.
