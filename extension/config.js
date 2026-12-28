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
    getActiveKeywords,
    getModelSpec,
    getPresetThreshold,
    getEffectiveThreshold,
    getEffectivePreset,
    formatThreshold,
    migrateSettings,
  };
})();
