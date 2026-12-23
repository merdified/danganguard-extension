# danganguard

**Muted words on X can't stop untagged *Danganronpa 2x2* screenshots, CGs, or video clips.**

`danganguard` is a free, open-source browser extension that automatically blurs *Danganronpa* images, multi-frame video clips, and spoiler keywords across X.com — **100% locally in your browser**.

> **Zero generative AI. Zero cloud uploads. Zero tracking.**
> Runs entirely on-device using a small, open-weights visual classifier. Never reads your DMs, never sends your images or browsing history anywhere, and is licensed under Apache 2.0.

---

## Install in 4 Steps

> **Important:** Download the release zip below — **do not** use GitHub's `Code → Download ZIP` button.

1. **Download** `danganguard-v1.0.0.zip` from **[GitHub Releases](https://github.com/merdified/danganguard-extension/releases/latest)**.
2. **Unzip** it to a permanent folder on your computer (don't delete or move it afterward).
3. **Open extensions** in Chrome (`chrome://extensions`), Edge (`edge://extensions`), Brave (`brave://extensions`), Helium (`helium://extensions`), Opera, or Vivaldi, and toggle **Developer mode** **ON** (top right).
4. **Click Load unpacked** and select the extracted folder (the one containing `manifest.json`).

*1-click install on the Chrome Web Store and Microsoft Edge Add-ons is planned next.*

---

## What It Blocks

- **On-device visual detection:** Catches untagged sprites, CGs, screenshots, link previews, and profile banners using WebGPU (or 6-thread CPU fallback) with a persistent local score cache.
- **Multi-frame video & GIF screening:** Enabled by default alongside hide-while-checking so spoilers don't flash before playback.
- **Instant keyword & `@username` filtering:** Covers Timeline tweets, quotes, **Today’s News**, **What’s happening** (including `/explore` tabs), **Who to follow**, **Search** autocomplete/results/media, and **Profile** headers/banners/`/media` — with built-in **English**, **Japanese & hashtags**, and **Custom** lists, plus optional profile icon screening.
- **You stay in control:** One-click **Show / Hide**, **Trust `@account`**, and opt-in **Not a spoiler** / **Missed spoiler** reporting (with **Undo**).

---

## FAQ

**Is this generative AI? Does it scrape art or upload my feed?**
No. There is **zero generative AI**, no LLMs, and no image generation. It uses a small on-device visual classifier that runs locally in your browser. Nothing from your feed is uploaded unless you explicitly click a report button.

**Does it read my DMs or risk getting my X account banned?**
No. It never reads your DMs, never touches your X cookies or login (`credentials: "omit"`), and makes zero authenticated X API calls.

**Why does it download a file the first time I open X?**
To keep the release ZIP small, the detector weights are downloaded once from [Hugging Face (`merdified/danganguard`)](https://huggingface.co/merdified/danganguard), verified by SHA-256 checksum, and cached locally in your browser:
- **`danganguard` (GPU / WebGPU):** `v1/danganguard_fp16.onnx` (`60.6 MB`)
- **`danganguard-cpu` (CPU / 6-thread WASM fallback):** `v1/danganguard_cpu_int8.onnx` (`30.7 MB`)

**Which browsers are supported?**
Chromium browsers: Chrome, Edge, Brave, Helium, Opera, and Vivaldi. Firefox and Safari are not yet supported.

---

## Desktop Companion App (Experimental · Coming Soon)

An experimental higher-accuracy **Desktop Companion App** (local GPU) is in development and will only be accessible via [Buy Me a Coffee](https://buymeacoffee.com/merdified). The extension already supports connecting to it on `127.0.0.1:8765` via **Advanced → Desktop Companion App** (permission is requested only when enabled, with automatic fallback to browser mode if it isn't running).

---

## Support

Free and open-source forever — if `danganguard` saved your playthrough, you can [buy me a coffee](https://buymeacoffee.com/merdified). Supporters help fund better models and unlock access to the upcoming experimental Desktop Companion App.

## Privacy, Bugs & License

- See [`PRIVACY.md`](PRIVACY.md) for the full privacy summary.
- Found a bug or false positive? Use **Report a bug** in the popup footer or open a [GitHub Issue](https://github.com/merdified/danganguard-extension/issues/new/choose) (please don't paste unblurred spoilers!).
- Released under the [Apache License 2.0](LICENSE).
