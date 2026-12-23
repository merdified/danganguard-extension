# danganguard

Local AI + keyword spoiler blocker for **X.com** (*Danganronpa 2x2 / Goodbye Despair*), running privately in your browser.

No images, video frames, browsing history, or account handles are ever sent to an external server.

## Installation

1. Download **`danganguard-v1.0.0.zip`** from the [GitHub Releases](https://github.com/merdified/danganguard-extension/releases) page.
2. Unzip it to a permanent folder on your computer.
3. Open `chrome://extensions` (or `helium://extensions` / `edge://extensions` / `brave://extensions`).
4. Enable **Developer mode** (top-right toggle).
5. Click **Load unpacked** and select the extracted folder (the one containing `manifest.json`).

## First-Run Model Download

Model weights are not bundled in the release zip to keep the extension download small. On first run, `danganguard` automatically downloads the appropriate ONNX model from [Hugging Face (`merdified/danganguard`)](https://huggingface.co/merdified/danganguard), verifies its SHA-256 checksum, and caches it locally in browser Cache Storage:

- **`danganguard` (WebGPU / dGPU):** `v1/danganguard_fp16.onnx` (60.58 MB)
- **`danganguard-cpu` (6-thread WASM fallback):** `v1/danganguard_cpu_int8.onnx` (30.65 MB)

## Privacy & License

- See [`PRIVACY.md`](PRIVACY.md) for the full privacy summary.
- Released under the [Apache License 2.0](LICENSE).
