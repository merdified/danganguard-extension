(() => {
  const MODELS = {
    "danganguard-heavy": {
      id: "danganguard-heavy",
      label: "danganguard-heavy",
      runtime: "local",
      presets: { strict: 0.4374, balanced: 0.6189, relaxed: 0.7385 },
      visiblePresets: ["strict", "balanced", "relaxed"],
      defaultPreset: "balanced",
    },
    danganguard: {
      id: "danganguard",
      label: "danganguard",
      runtime: "webgpu",
      onnxFile: "danganguard_fp16.onnx",
      localOnnxFile: "student_convnext_tiny_288_v4_fp16.onnx",
      sizeBytes: 63520755,
      sha256: "7862dbc0f058b3a3e9160a2c3defd2230a069e24043b174361522040671ad7b0",
      inputName: "pixel_values",
      outputName: "prob",
      inputSize: 288,
      mean: [0.485, 0.456, 0.406],
      std: [0.229, 0.224, 0.225],
      presets: { strict: 0.5205, balanced: 0.5903, relaxed: 0.6450 },
      visiblePresets: ["strict", "balanced", "relaxed"],
      defaultPreset: "balanced",
    },
    "danganguard-cpu": {
      id: "danganguard-cpu",
      label: "danganguard-cpu",
      runtime: "wasm",
      onnxFile: "danganguard_cpu_int8.onnx",
      localOnnxFile: "student_convnext_tiny_288_v4_int8.onnx",
      sizeBytes: 32136226,
      sha256: "2e94cf937a61535d8562d71c07c7fdac3f65ef242683faf063e812fe5e2f5d9d",
      inputName: "pixel_values",
      outputName: "prob",
      inputSize: 288,
      mean: [0.485, 0.456, 0.406],
      std: [0.229, 0.224, 0.225],
      presets: { strict: 0.5133, balanced: 0.6041, relaxed: 0.6502 },
      visiblePresets: ["strict", "balanced", "relaxed"],
      defaultPreset: "balanced",
    },
  };

  const DEFAULT_COMPANION_URL = "http://127.0.0.1:8765";
  const COMPANION_HEALTH_TIMEOUT_MS = 1200;
  const MODEL_CACHE_NAME = "danganguard-models-v1";
  const MODEL_HF_REPO = "https://huggingface.co/merdified/danganguard";
  const MODEL_REMOTE_BASE_URL = `${MODEL_HF_REPO}/resolve/main/v1`;
  const GITHUB_REPO = "merdified/danganguard-extension";
  const GITHUB_ISSUES_URL = `https://github.com/${GITHUB_REPO}/issues/new/choose`;
  // Set to deployed Cloudflare Worker URL (e.g. https://danganguard-reports.<subdomain>.workers.dev)
  // and add that origin to manifest.json host_permissions.
  const REPORT_API_URL = "https://danganguard-reports.danganguard.workers.dev";
  const DONATE_URL = "https://buymeacoffee.com/merdified";
  const DONATE_PROMPT_THRESHOLD = 10;
  const WEBGPU_PROBE_MAX_MS = 250;
  const CALIBRATION_VERSION = 6;

  // Built-in Danganronpa 2: Goodbye Despair & Danganronpa 2x2 cast + key terms.
  // Distinctive single names are matched directly; common everyday words (e.g. "soda", "sonia")
  // are matched as full names to minimize false positives on unrelated posts.
  const DR2_CAST_KEYWORDS = [
    // Hashtags
    "#danganronpa2",
    "#danganronpa2x2",
    "#dr2x2",
    "#sdr2",
    // Game & series terms
    "danganronpa 2",
    "danganronpa 2x2",
    "dr2x2",
    "sdr2",
    "goodbye despair",
    "slayhem mode",
    "jabberwock island",
    "neo world program",
    "hope's peak academy",
    "hopes peak academy",
    "hope's peak",
    "hopes peak",
    "super duper high school level",
    "super high school level",
    "shsl",
    // Mascots & mastermind
    "monokuma",
    "monomi",
    "usami",
    "junko enoshima",
    // Danganronpa 2: Goodbye Despair returning cast (16 students)
    "hajime hinata",
    "izuru kamukura",
    "kamukura",
    "nagito komaeda",
    "komaeda",
    "nagito",
    "chiaki nanami",
    "chiaki",
    "gundham tanaka",
    "gundam tanaka",
    "gundham",
    "kazuichi soda",
    "kazuichi souda",
    "kazuichi",
    "byakuya togami",
    "ultimate impostor",
    "ultimate imposter",
    "teruteru hanamura",
    "teruteru",
    "nekomaru nidai",
    "nekomaru",
    "mechamaru",
    "fuyuhiko kuzuryu",
    "fuyuhiko",
    "kuzuryu",
    "akane owari",
    "sonia nevermind",
    "hiyoko saionji",
    "hiyoko",
    "saionji",
    "mahiru koizumi",
    "mahiru",
    "mikan tsumiki",
    "tsumiki",
    "ibuki mioda",
    "ibuki",
    "peko pekoyama",
    "pekoyama",
    // Danganronpa 2x2 new character (Slayhem Mode)
    "sakutaro higashi",
    "sakutaro",
    "john danganronpa",
  ];

  // Built-in Japanese terms, hashtags, returning DR2 cast & Sakutaro Higashi (東 才空太郎).
  const DR2_JP_CAST_KEYWORDS = [
    // Hashtags & titles / terms
    "#danganronpa2",
    "#danganronpa2x2",
    "#dr2x2",
    "#sdr2",
    "#ダンガンロンパ",
    "#ダンガンロンパ2",
    "#ダンガンロンパ2x2",
    "#スーパーダンガンロンパ2",
    "#スーダン2",
    "ダンガンロンパ2",
    "ダンガンロンパ 2",
    "ダンガンロンパ2x2",
    "ダンガンロンパ 2x2",
    "スーパーダンガンロンパ2",
    "スーダン2",
    "さよなら絶望学園",
    "キョウキモード",
    "ジャバウォック島",
    "新世界プログラム",
    "希望ヶ峰学園",
    "希望ケ峰学園",
    "希望ヶ峰",
    "超高校級",
    "モノクマ",
    "モノミ",
    "ウサミ",
    "江ノ島盾子",
    // Returning DR2 cast (16 students) + Sakutaro Higashi
    "日向創",
    "日向 創",
    "カムクライズル",
    "狛枝凪斗",
    "狛枝 凪斗",
    "狛枝",
    "七海千秋",
    "七海 千秋",
    "田中眼蛇夢",
    "田中 眼蛇夢",
    "左右田和一",
    "左右田 和一",
    "十神白夜",
    "十神 白夜",
    "花村輝々",
    "花村 輝々",
    "弐大猫丸",
    "弐大 猫丸",
    "メカマル",
    "九頭龍冬彦",
    "九頭龍 冬彦",
    "終里赤音",
    "終里 赤音",
    "ソニア・ネヴァーマインド",
    "ソニアネヴァーマインド",
    "西園寺日寄子",
    "西園寺 日寄子",
    "小泉真昼",
    "小泉 真昼",
    "罪木蜜柑",
    "罪木 蜜柑",
    "澪田唯吹",
    "澪田 唯吹",
    "辺古山ペコ",
    "辺古山 ペコ",
    "東才空太郎",
    "東 才空太郎",
    "才空太郎",
  ];

  const CHANGELOG = [
    {
      version: "1.1.5",
      date: "2026-12-30",
      changes: [
        "Hid matched keywords and \"Trust @handle\" buttons on hidden spoiler overlays until revealed so usernames and keywords don't give spoilers away.",
        "Added an Extras toggle (\"Show Trust button on hidden spoilers\", off by default) if you prefer keeping the Trust button visible before revealing.",
        "Fixed on-screen videos briefly flashing unblurred before video frame checks start while waiting for the video to load.",
      ],
    },
    {
      version: "1.1.4",
      date: "2026-12-29",
      changes: [
        "Detected translated X post text for keyword filtering and text blur.",
        "Fixed media score mismatches when X recycles timeline posts, Extras toggles not rescanning or untracking right away, and long-session memory leaks.",
        "Added network timeouts and non-blocking download status so stalled downloads or slow fetches no longer freeze the engine or popup.",
        "Included English #danganronpa2 / #danganronpa2x2 hashtags in the English preset and reduced false handle keyword matches.",
        "Improved video frame checks, action-bar report popover rollback and Escape-key support, and kept your Sensitivity preset when clicking Reset extras.",
      ],
    },
    {
      version: "1.1.3",
      date: "2026-12-28",
      changes: [
        "Fixed some videos on X losing their spoiler blur, unblocking autoplay, or missing the action bar report button once playback starts.",
        "Added automatic recovery so videos stay protected even when X removes their thumbnail overlay.",
      ],
    },
    {
      version: "1.1.2",
      date: "2026-12-28",
      changes: [
        "Fixed videos randomly pausing, stuttering, or dropping frames while scrolling and watching your timeline.",
        "Fixed autoplay hijacking active videos or unpausing videos you paused.",
        "Made video frame checks lighter and asynchronous so scrolling and playback stay smooth.",
      ],
    },
    {
      version: "1.1.1",
      date: "2026-12-28",
      changes: [
        "Fixed videos failing checks and showing \"Unchecked\" while scrolling your timeline.",
        "Fixed videos staying paused or getting interrupted mid-playback while other videos are checked.",
        "Prioritized videos on your screen first so they finish checking faster.",
      ],
    },
    {
      version: "1.1.0",
      date: "2026-12-27",
      changes: [
        "Safe posts stay clean now. To report a missed spoiler, tap the gavel button under the post. If there's more than one image or video, you can pick which one.",
        "Blurred posts have a cleaner look, with the button in the middle. Once you show one, it shrinks to a small Hide button in the top left.",
        "Miss the old top-left badges? Turn on \"Classic badges\" in Extras.",
        "Fixed GIFs and videos staying blurred after you clicked Show.",
        "Fixed videos pausing or restarting while being checked.",
        "Fixed the hard-to-read \"Not a spoiler\" hover and tooltips getting stuck.",
      ],
    },
    {
      version: "1.0.3",
      date: "2026-12-27",
      changes: [
        "Fixed an issue where videos on X could sometimes pause or restart while being checked.",
      ],
    },
    {
      version: "1.0.2",
      date: "2026-12-26",
      changes: [
        "Removed the GitHub-based update checker and https://api.github.com/* host permission in preparation for Chrome Web Store release.",
      ],
    },
    {
      version: "1.0.1",
      date: "2026-12-26",
      changes: [
        "Clarified that donations are purely voluntary with no locked features and that the upcoming Desktop Companion App will be free for everyone.",
        "Removed the Desktop Companion App note from General and moved its toggle into Developer and diagnostics under Extras.",
        "Silenced Chromium's Windows WebGPU powerPreference console warning.",
      ],
    },
    {
      version: "1.0.0",
      date: "2026-12-23",
      changes: ["Initial release."],
    },
  ];

  const DEFAULT_SETTINGS = {
    calibrationVersion: CALIBRATION_VERSION,
    enabled: true,
    threshold: 0.5903,
    preset: "balanced",
    useCompanionApp: false,
    companionUrl: DEFAULT_COMPANION_URL,
    browserModelPreference: "auto",
    modelThresholds: {
      "danganguard-heavy": 0.6189,
      danganguard: 0.5903,
      "danganguard-cpu": 0.6041,
    },
    modelPresets: {
      "danganguard-heavy": "balanced",
      danganguard: "balanced",
      "danganguard-cpu": "balanced",
    },
    trustedHandles: [],
    blurTweetText: true,
    keywordFilterEnabled: true,
    filterUsernames: true,
    useDr2CastPreset: true,
    useDr2JpPreset: true,
    customKeywords: [],
    showPresetThresholds: false,
    showBadges: false,
    useLegacyBadges: false,
    showTrustWhileHidden: false,
    badgeVerbosity: "simple",
    hideWhileScanning: true,
    includeVideoThumbs: true,
    multiFrameVideo: true,
    includeCardImages: true,
    includeProfileIcons: false,
  };

  const ENGINE_STATUS = {
    LOCAL_SERVER: "LOCAL_SERVER",
    BROWSER_MODE: "BROWSER_MODE",
    DOWNLOADING: "DOWNLOADING",
    SERVER_OFF: "SERVER_OFF",
  };

  function normalizeHandle(raw) {
    if (typeof raw !== "string") return "";
    const cleaned = raw.trim().replace(/^@+/, "").toLowerCase();
    return cleaned || "";
  }

  function normalizeKeyword(raw) {
    if (typeof raw !== "string") return "";
    const cleaned = raw
      .normalize("NFKC")
      .replace(/×/g, "x")
      .replace(/[’‘]/g, "'")
      .trim()
      .replace(/\s+/g, " ")
      .toLowerCase();
    return cleaned || "";
  }

  function getActiveKeywords(settings) {
    if (!settings || !settings.keywordFilterEnabled) return [];
    const seen = new Set();
    const out = [];
    const add = (kw) => {
      const n = normalizeKeyword(kw);
      if (n && !seen.has(n)) {
        seen.add(n);
        out.push(n);
      }
    };
    if (settings.useDr2CastPreset !== false) {
      for (const kw of DR2_CAST_KEYWORDS) add(kw);
    }
    if (settings.useDr2JpPreset !== false) {
      for (const kw of DR2_JP_CAST_KEYWORDS) add(kw);
    }
    if (Array.isArray(settings.customKeywords)) {
      for (const kw of settings.customKeywords) add(kw);
    }
    return out;
  }

  function getModelSpec(modelId) {
    return MODELS[modelId] || MODELS.danganguard;
  }

  function getPresetThreshold(modelId, preset) {
    const spec = getModelSpec(modelId);
    if (preset && Object.prototype.hasOwnProperty.call(spec.presets, preset)) {
      return Number(spec.presets[preset]);
    }
    return Number(spec.presets[spec.defaultPreset]);
  }

  function formatThreshold(v) {
    return Number(v).toFixed(4);
  }

  function getEffectiveThreshold(settings, modelId) {
    if (
      settings &&
      settings.modelThresholds &&
      typeof settings.modelThresholds[modelId] === "number" &&
      Number.isFinite(settings.modelThresholds[modelId])
    ) {
      return settings.modelThresholds[modelId];
    }
    if (
      modelId === "danganguard" &&
      settings &&
      typeof settings.threshold === "number" &&
      Number.isFinite(settings.threshold)
    ) {
      return settings.threshold;
    }
    const spec = getModelSpec(modelId);
    return getPresetThreshold(modelId, spec.defaultPreset);
  }

  function getEffectivePreset(settings, modelId) {
    if (settings && settings.modelPresets && settings.modelPresets[modelId]) {
      return settings.modelPresets[modelId];
    }
    if (modelId === "danganguard" && settings && settings.preset) {
      return settings.preset;
    }
    return getModelSpec(modelId).defaultPreset;
  }

  function migrateSettings(raw) {
    const base = { ...DEFAULT_SETTINGS, ...(raw || {}) };
    let prefMigrated = false;
    if (base.browserModelPreference === "danganguard-fast") {
      base.browserModelPreference = "danganguard";
      prefMigrated = true;
    } else if (base.browserModelPreference === "danganguard-lite") {
      base.browserModelPreference = "danganguard-cpu";
      prefMigrated = true;
    }
    if (!Array.isArray(base.customKeywords)) {
      base.customKeywords = [];
      prefMigrated = true;
    }
    if (typeof base.useDr2JpPreset !== "boolean") {
      base.useDr2JpPreset = true;
      prefMigrated = true;
    }
    if (typeof base.filterUsernames !== "boolean") {
      base.filterUsernames = true;
      prefMigrated = true;
    }
    if (typeof base.includeProfileIcons !== "boolean") {
      base.includeProfileIcons = false;
      prefMigrated = true;
    }
    if (typeof base.useLegacyBadges !== "boolean") {
      base.useLegacyBadges = false;
      prefMigrated = true;
    }
    if (typeof base.useCompanionApp !== "boolean") {
      base.useCompanionApp = false;
      prefMigrated = true;
    }
    if (base.modelThresholds && typeof base.modelThresholds["danganguard-heavy"] !== "number") {
      base.modelThresholds = {
        ...base.modelThresholds,
        "danganguard-heavy": DEFAULT_SETTINGS.modelThresholds["danganguard-heavy"],
      };
      prefMigrated = true;
    }
    if (base.modelPresets && !base.modelPresets["danganguard-heavy"]) {
      base.modelPresets = {
        ...base.modelPresets,
        "danganguard-heavy": base.preset || "balanced",
      };
      prefMigrated = true;
    }
    const hasValidThresholds =
      base.modelThresholds &&
      typeof base.modelThresholds.danganguard === "number" &&
      typeof base.modelThresholds["danganguard-cpu"] === "number";
    if (base.calibrationVersion === CALIBRATION_VERSION && hasValidThresholds) {
      return { settings: base, migrated: prefMigrated };
    }
    const migratedSettings = {
      ...base,
      calibrationVersion: CALIBRATION_VERSION,
      threshold: DEFAULT_SETTINGS.threshold,
      preset: DEFAULT_SETTINGS.preset,
      modelThresholds: { ...DEFAULT_SETTINGS.modelThresholds },
      modelPresets: { ...DEFAULT_SETTINGS.modelPresets },
    };
    return { settings: migratedSettings, migrated: true };
  }

  function getMigratedStoragePatch(settings) {
    const s = settings || DEFAULT_SETTINGS;
    return {
      calibrationVersion: s.calibrationVersion,
      threshold: s.threshold,
      preset: s.preset,
      useCompanionApp: s.useCompanionApp,
      browserModelPreference: s.browserModelPreference,
      modelThresholds: s.modelThresholds,
      modelPresets: s.modelPresets,
      customKeywords: s.customKeywords,
      useDr2JpPreset: s.useDr2JpPreset,
      filterUsernames: s.filterUsernames,
      includeProfileIcons: s.includeProfileIcons,
      useLegacyBadges: s.useLegacyBadges,
    };
  }

  function parseCompanionUrl(rawUrl) {
    const raw =
      typeof rawUrl === "string" && rawUrl.trim() ? rawUrl.trim() : DEFAULT_COMPANION_URL;
    let u;
    try {
      u = new URL(raw);
    } catch {
      return null;
    }
    if (u.protocol !== "http:") return null;
    if (u.hostname !== "127.0.0.1" && u.hostname !== "localhost") return null;
    const baseUrl = u.toString().replace(/\/+$/, "");
    return {
      baseUrl,
      originPattern: `http://${u.hostname}/*`,
    };
  }

  function isAllowedTwimgUrl(rawUrl) {
    if (typeof rawUrl !== "string" || !rawUrl.trim()) return false;
    try {
      const u = new URL(rawUrl.trim());
      return u.protocol === "https:" && u.hostname === "pbs.twimg.com";
    } catch {
      return false;
    }
  }

  function mediaKeyFromUrl(urlStr) {
    try {
      const u = new URL(urlStr);
      let path = u.pathname;
      if (u.hostname === "pbs.twimg.com" && path.startsWith("/profile_images/")) {
        path = path.replace(/_(normal|bigger|mini|200x200|400x400)(\.[a-z0-9]+)$/i, "_400x400$2");
      }
      return `${u.origin}${path}`;
    } catch {
      return String(urlStr || "").split("?")[0];
    }
  }

  function optimizeTwimgUrl(rawUrl) {
    try {
      const u = new URL(rawUrl);
      if (u.hostname === "pbs.twimg.com" && u.pathname.startsWith("/media/")) {
        const cur = u.searchParams.get("name");
        if (cur && ["large", "orig", "4096x4096", "medium"].includes(cur)) {
          u.searchParams.set("name", "small");
          return u.toString();
        }
      }
      if (u.hostname === "pbs.twimg.com" && u.pathname.startsWith("/profile_images/")) {
        const nextPath = u.pathname.replace(
          /_(normal|bigger|mini|200x200)(\.[a-z0-9]+)$/i,
          "_400x400$2"
        );
        if (nextPath !== u.pathname) {
          u.pathname = nextPath;
          return u.toString();
        }
      }
    } catch {}
    return rawUrl;
  }

  const CJK_RE = /[\u3040-\u30FF\u4E00-\u9FFF]/;

  function normalizeForKeywordMatch(str) {
    return String(str || "").normalize("NFKC").replace(/×/g, "x").replace(/[’‘]/g, "'");
  }

  function escapeRegex(str) {
    return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }

  function buildKeywordMatchers(keywords) {
    const list = Array.isArray(keywords) ? keywords : [];
    if (!list.length) {
      return {
        keywordRegex: null,
        cjkRegex: null,
        handleSubstrRegex: null,
        handleBoundedRegex: null,
      };
    }
    const cjk = [];
    const hashTerms = [];
    const plainTerms = [];
    const handleSubstrSet = new Set();
    const handleBoundedSet = new Set();

    for (const kw of list) {
      const n = normalizeForKeywordMatch(kw);
      if (!n) continue;
      if (CJK_RE.test(n)) {
        cjk.push(n);
      } else if (n.startsWith("#")) {
        hashTerms.push(n);
      } else {
        plainTerms.push(n);
      }
      const compact = n.replace(/^#/, "").replace(/[\s'’‘・\-_.]+/g, "");
      if (!compact) continue;
      if (CJK_RE.test(compact) || compact.length >= 5) {
        handleSubstrSet.add(compact);
      } else if (compact.length === 4) {
        handleBoundedSet.add(compact);
      }
    }

    let cjkRegex = null;
    if (cjk.length > 0) {
      cjk.sort((a, b) => b.length - a.length);
      cjkRegex = new RegExp(`(?:${cjk.map(escapeRegex).join("|")})`, "iu");
    }

    const parts = [];
    if (hashTerms.length > 0) {
      hashTerms.sort((a, b) => b.length - a.length);
      parts.push(`(?<![\\p{L}\\p{N}#])(?:${hashTerms.map(escapeRegex).join("|")})(?![\\p{L}\\p{N}])`);
    }
    if (plainTerms.length > 0) {
      plainTerms.sort((a, b) => b.length - a.length);
      parts.push(`(?<![\\p{L}\\p{N}])(?:${plainTerms.map(escapeRegex).join("|")})(?![\\p{L}\\p{N}])`);
    }
    let keywordRegex = null;
    if (parts.length > 0) {
      try {
        keywordRegex = new RegExp(parts.join("|"), "iu");
      } catch {
        if (plainTerms.length > 0) {
          keywordRegex = new RegExp(`\\b(?:${plainTerms.map(escapeRegex).join("|")})\\b`, "i");
        }
      }
    }

    const handleSubstrTerms = Array.from(handleSubstrSet).sort((a, b) => b.length - a.length);
    const handleSubstrRegex =
      handleSubstrTerms.length > 0
        ? new RegExp(`(?:${handleSubstrTerms.map(escapeRegex).join("|")})`, "iu")
        : null;

    const handleBoundedTerms = Array.from(handleBoundedSet).sort((a, b) => b.length - a.length);
    const handleBoundedRegex =
      handleBoundedTerms.length > 0
        ? new RegExp(`(?:^|[_\\-.])(${handleBoundedTerms.map(escapeRegex).join("|")})(?:$|[_\\-.0-9])`, "iu")
        : null;

    return { keywordRegex, cjkRegex, handleSubstrRegex, handleBoundedRegex };
  }

  function matchKeywordInText(text, matchers) {
    if (!matchers || (!matchers.keywordRegex && !matchers.cjkRegex) || !text) return "";
    const norm = normalizeForKeywordMatch(text);
    if (matchers.cjkRegex) {
      const cm = matchers.cjkRegex.exec(norm);
      if (cm) return cm[0];
    }
    if (matchers.keywordRegex) {
      const m = matchers.keywordRegex.exec(norm);
      if (m) return m[0];
    }
    return "";
  }

  function matchHandleKeyword(rawHandle, matchers) {
    if (!matchers || !rawHandle) return "";
    const raw = normalizeForKeywordMatch(rawHandle).replace(/^@+/, "");
    if (!raw) return "";
    if (matchers.handleBoundedRegex) {
      const bm = matchers.handleBoundedRegex.exec(raw);
      if (bm) return bm[1] || bm[0];
    }
    if (matchers.handleSubstrRegex) {
      const compact = raw.replace(/[\s'’‘・\-_.]+/g, "");
      if (compact) {
        const sm = matchers.handleSubstrRegex.exec(compact);
        if (sm) return sm[0];
      }
    }
    return "";
  }

  function getEffectiveVideoScore(st, thr, multiFrameVideo = true) {
    if (!multiFrameVideo || !st || !st.frameStats || !(st.frameStats.count > 0)) {
      return st ? st.score : 0;
    }
    const fs = st.frameStats;
    const allScores = [
      st.score,
      ...(Array.isArray(fs.scores) ? fs.scores : typeof fs.maxScore === "number" ? [fs.maxScore] : []),
    ]
      .filter((s) => typeof s === "number")
      .sort((a, b) => b - a);
    const maxS = allScores.length > 0 ? allScores[0] : st.score;
    const secondS = allScores.length >= 2 ? allScores[1] : maxS;
    const highConfThr = Math.min(0.92, thr + 0.25);
    return maxS >= highConfThr ? maxS : secondS;
  }

  globalThis.DG_CONFIG = {
    DEFAULT_COMPANION_URL,
    COMPANION_HEALTH_TIMEOUT_MS,
    MODEL_CACHE_NAME,
    MODEL_HF_REPO,
    MODEL_REMOTE_BASE_URL,
    GITHUB_REPO,
    GITHUB_ISSUES_URL,
    REPORT_API_URL,
    DONATE_URL,
    DONATE_PROMPT_THRESHOLD,
    WEBGPU_PROBE_MAX_MS,
    CALIBRATION_VERSION,
    DR2_CAST_KEYWORDS,
    DR2_JP_CAST_KEYWORDS,
    CHANGELOG,
    ENGINE_STATUS,
    MODELS,
    DEFAULT_SETTINGS,
    normalizeHandle,
    normalizeKeyword,
    normalizeForKeywordMatch,
    getActiveKeywords,
    buildKeywordMatchers,
    matchKeywordInText,
    matchHandleKeyword,
    getModelSpec,
    getPresetThreshold,
    getEffectiveThreshold,
    getEffectivePreset,
    getEffectiveVideoScore,
    formatThreshold,
    migrateSettings,
    getMigratedStoragePatch,
    parseCompanionUrl,
    isAllowedTwimgUrl,
    mediaKeyFromUrl,
    optimizeTwimgUrl,
  };
})();
