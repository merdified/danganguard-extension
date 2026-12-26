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

Works on Chrome, Edge, Brave, Helium, and other Chromium browsers.

1. Download the `.zip` from [GitHub Releases](https://github.com/merdified/danganguard-extension/releases/latest).
2. Open `chrome://extensions` (or `edge://extensions`, `brave://extensions`).
3. Turn on **Developer mode** in the top right.
4. Drag and drop the `.zip` onto the page.

> If drag-and-drop doesn't work in your browser, unzip the file and click **Load unpacked** instead.

Chrome Web Store and Edge Add-ons listings are planned.

## Support

If danganguard saved your playthrough, you can optionally [buy me a coffee](https://buymeacoffee.com/merdified) to support development. Donations are purely voluntary and don't unlock any extra features — everything, including the upcoming higher-accuracy local desktop companion app, will be free for everyone.

## Privacy, bugs & license

- Full privacy details are in [`PRIVACY.md`](PRIVACY.md). Nothing is sent anywhere unless you click a report button on a post.
- Found a bug? Use the bug report button in the extension popup footer or open a [GitHub issue](https://github.com/merdified/danganguard-extension/issues/new/choose) (please don't post unblurred spoilers).
- Licensed under [Apache 2.0](LICENSE).
