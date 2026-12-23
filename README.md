# <img src="extension/icons/icon128.png" alt="danganguard logo" width="32" align="absmiddle"> danganguard

[![GitHub Releases](https://img.shields.io/badge/GitHub%20Releases-Download-181717?logo=github)](https://github.com/merdified/danganguard-extension/releases/latest)
[![Buy Me a Coffee](https://img.shields.io/badge/Buy%20Me%20a%20Coffee-Support-FFDD00?logo=buymeacoffee&logoColor=black)](https://buymeacoffee.com/merdified)

This browser extension blurs Danganronpa spoiler images, videos, GIFs, and keywords on X.

<img src="assets/screenshots/x-media-controls.png" alt="Blurred media post on X showing Show, Trust, and Not a spoiler buttons" width="600">

- Catches untagged sprites, CGs, screenshots, and video clips across your timeline, search, trending, and profiles.
- Includes built-in English and Japanese keyword lists, plus your own custom keywords.
- You can Show/Hide any blurred post, trust @accounts, or report missed spoilers and false positives.
- Runs locally in your browser. It doesn't use generative AI, upload your feed, track you, or read your DMs.
- Downloads a local detection model (~30-60 MB) from [Hugging Face](https://huggingface.co/merdified/danganguard) once on first run so the extension zip stays small.

## Install

Works on Chrome and Chromium-based browsers like Edge, Brave, and Helium. Firefox and Safari aren't supported yet.

1. Download the `.zip` from [GitHub Releases](https://github.com/merdified/danganguard-extension/releases/latest) (don't use GitHub's `Code → Download ZIP` button).
2. Open your browser's extensions page (`chrome://extensions`, `edge://extensions`, `brave://extensions`, `helium://extensions`, etc.) and turn on **Developer mode** in the top right.
3. Drag and drop the `.zip` onto the extensions page (or unzip it somewhere permanent and click **Load unpacked** on the extracted folder containing `manifest.json`).

Chrome Web Store and Edge Add-ons listings are planned.

## Support

If danganguard saved your playthrough, you can [buy me a coffee](https://buymeacoffee.com/merdified). Supporters help fund better models and get access to an upcoming higher-accuracy local desktop companion app.

## Privacy, bugs & license

- Full privacy details are in [`PRIVACY.md`](PRIVACY.md). Nothing is sent anywhere unless you click a report button on a post.
- Found a bug? Use the bug report button in the extension popup footer or open a [GitHub issue](https://github.com/merdified/danganguard-extension/issues/new/choose) (please don't post unblurred spoilers).
- Licensed under [Apache 2.0](LICENSE).
