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

  const DEFAULT_SERVER = "http://127.0.0.1:8765";
  const MODEL_CACHE_NAME = "danganguard-models-v1";
  const MODEL_HF_REPO = "https://huggingface.co/merdified/danganguard";
  const MODEL_REMOTE_BASE_URL = `${MODEL_HF_REPO}/resolve/main/v1`;
  const GITHUB_REPO = "merdified/danganguard-extension";
  const GITHUB_RELEASES_URL = `https://github.com/${GITHUB_REPO}/releases`;
  const UPDATE_CHECK_URL = `https://api.github.com/repos/${GITHUB_REPO}/releases/latest`;
  const UPDATE_CHECK_TTL_MS = 6 * 60 * 60 * 1000;
  const DONATE_URL = "https://buymeacoffee.com/merdified";
  const DONATE_PROMPT_THRESHOLD = 5;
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

  const CHANGELOG = [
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
    enginePreference: "browser",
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
    useDr2CastPreset: true,
    customKeywords: [],
    showPresetThresholds: false,
    showBadges: false,
    badgeVerbosity: "simple",
    hideWhileScanning: false,
    includeVideoThumbs: true,
    multiFrameVideo: false,
    includeCardImages: true,
    serverUrl: DEFAULT_SERVER,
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
    const cleaned = raw.trim().replace(/\s+/g, " ").toLowerCase();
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
    if (Array.isArray(settings.customKeywords)) {
      for (const kw of settings.customKeywords) add(kw);
    }
    return out;
  }

  function compareSemver(a, b) {
    const parse = (v) =>
      String(v || "0.0.0")
        .replace(/^v/i, "")
        .split("-")[0]
        .split(".")
        .map((n) => parseInt(n, 10) || 0);
    const pa = parse(a);
    const pb = parse(b);
    const len = Math.max(pa.length, pb.length, 3);
    for (let i = 0; i < len; i++) {
      const da = pa[i] || 0;
      const db = pb[i] || 0;
      if (da !== db) return da > db ? 1 : -1;
    }
    return 0;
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
    if (!["browser", "auto", "local"].includes(base.enginePreference)) {
      base.enginePreference = DEFAULT_SETTINGS.enginePreference;
      prefMigrated = true;
    }
    if (!Array.isArray(base.customKeywords)) {
      base.customKeywords = [];
      prefMigrated = true;
    }
    const hasValidThresholds =
      base.modelThresholds &&
      typeof base.modelThresholds["danganguard-heavy"] === "number" &&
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
    DEFAULT_SERVER,
    HEALTH_TIMEOUT_MS: 1500,
    MODEL_CACHE_NAME,
    MODEL_HF_REPO,
    MODEL_REMOTE_BASE_URL,
    GITHUB_REPO,
    GITHUB_RELEASES_URL,
    UPDATE_CHECK_URL,
    UPDATE_CHECK_TTL_MS,
    DONATE_URL,
    DONATE_PROMPT_THRESHOLD,
    WEBGPU_PROBE_MAX_MS,
    CALIBRATION_VERSION,
    DR2_CAST_KEYWORDS,
    CHANGELOG,
    ENGINE_STATUS,
    MODELS,
    DEFAULT_SETTINGS,
    normalizeHandle,
    normalizeKeyword,
    getActiveKeywords,
    compareSemver,
    getModelSpec,
    getPresetThreshold,
    getEffectiveThreshold,
    getEffectivePreset,
    formatThreshold,
    migrateSettings,
  };
})();
