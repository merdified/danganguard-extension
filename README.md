# danganguard

Local AI + keyword spoiler blocker for **X.com** (*Danganronpa 2x2 / Goodbye Despair*), running privately in your browser.

No images, video frames, browsing history, or account handles are ever sent automatically to an external server.

## Features

- **In-browser AI screening:** Runs locally via ONNX Runtime Web (WebGPU FP16 or 6-thread WASM INT8 fallback) with persistent IndexedDB score caching (auto-invalidated on model update).
- **Multi-frame video & GIF checks:** Enabled by default alongside hide-while-checking so spoiler frames are caught before playback.
- **Instant keyword filtering:** Blurs matching tweets, **Today’s News**, **What’s happening** (including `/explore` tabs), **Who to follow**, **Search** autocomplete/results/media, and **Profile** headers/banners/`/media` immediately with built-in **English**, **Japanese & hashtags**, **Custom** keyword lists, **author name & `@username` matching**, and **opt-in profile icon screening**.
- **First-run progress toast:** Compact status toast on X.com while the model downloads and initializes for the first time.
- **Opt-in reporting:** Click **Not a spoiler** / **Missed spoiler** on any screened media (or **Undo** to remove). Use **Report a bug** in the popup footer for GitHub Issue Forms.

## Installation (GitHub Releases — Chrome Web Store planned later)

1. Download **`danganguard-v1.0.0.zip`** from the [GitHub Releases](https://github.com/merdified/danganguard-extension/releases) page.
2. Unzip it to a permanent folder on your computer.
3. Open `chrome://extensions` (or `helium://extensions` / `edge://extensions` / `brave://extensions`).
4. Enable **Developer mode** (top-right toggle).
5. Click **Load unpacked** and select the extracted folder (the one containing `manifest.json`).

## First-Run Model Download

Model weights are not bundled in the release zip to keep the download small. On first run, `danganguard` automatically downloads the appropriate ONNX model from [Hugging Face (`merdified/danganguard`)](https://huggingface.co/merdified/danganguard), verifies its SHA-256 checksum, and caches it locally in browser Cache Storage:

- **`danganguard` (WebGPU / dGPU):** `v1/danganguard_fp16.onnx` (60.58 MB)
- **`danganguard-cpu` (6-thread WASM fallback):** `v1/danganguard_cpu_int8.onnx` (30.65 MB)

## Privacy & License

- See [`PRIVACY.md`](PRIVACY.md) for the full privacy summary.
- Released under the [Apache License 2.0](LICENSE).
