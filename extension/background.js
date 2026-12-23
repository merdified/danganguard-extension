importScripts("config.js");

const {
  DEFAULT_SERVER,
  HEALTH_TIMEOUT_MS,
  UPDATE_CHECK_URL,
  UPDATE_CHECK_TTL_MS,
  ENGINE_STATUS,
  DEFAULT_SETTINGS,
  getEffectiveThreshold,
  compareSemver,
  migrateSettings,
} = globalThis.DG_CONFIG;
const PROBE_CACHE_TTL_MS = 2000;
const CLASSIFY_TIMEOUT_MS = 30000;
const UPDATE_TIMEOUT_MS = 5000;
const OFFSCREEN_PATH = "offscreen.html";
const REPORTS_STORAGE_KEY = "dr2g_reports";
const REPORTS_MAX_ITEMS = 500;
const FEEDBACK_TIMEOUT_MS = 2500;
const UPDATE_STORAGE_KEY = "dr2g_update_state";
const BLOCKED_STATS_KEY = "dr2g_blocked_stats";
const BLOCKED_RECENT_KEYS_MAX = 200;

let cachedProbe = null;
let cachedProbeAt = 0;
let creatingOffscreen = null;
let blockedStatsChain = Promise.resolve();

async function getSettings() {
  const raw = await chrome.storage.local.get(DEFAULT_SETTINGS);
  const { settings, migrated } = migrateSettings(raw);
  if (migrated) {
    await chrome.storage.local.set({
      calibrationVersion: settings.calibrationVersion,
      threshold: settings.threshold,
      preset: settings.preset,
      enginePreference: settings.enginePreference,
      browserModelPreference: settings.browserModelPreference,
      modelThresholds: settings.modelThresholds,
      modelPresets: settings.modelPresets,
      customKeywords: settings.customKeywords,
    });
  }
  return settings;
}

async function getServerUrl(storedUrl) {
  if (typeof storedUrl === "string" && storedUrl.trim()) {
    return storedUrl.trim().replace(/\/+$/, "");
  }
  const { serverUrl } = await chrome.storage.local.get({ serverUrl: DEFAULT_SERVER });
  return (serverUrl || DEFAULT_SERVER).replace(/\/+$/, "");
}

async function fetchWithTimeout(url, options, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function probeLocalServer(force = false) {
  const now = Date.now();
  if (!force && cachedProbe && now - cachedProbeAt < PROBE_CACHE_TTL_MS) {
    return cachedProbe;
  }
  const base = await getServerUrl();
  try {
    const res = await fetchWithTimeout(`${base}/health`, { method: "GET" }, HEALTH_TIMEOUT_MS);
    if (!res.ok) {
      cachedProbe = { online: false, health: null, error: `HTTP ${res.status}` };
    } else {
      const data = await res.json();
      cachedProbe = { online: true, health: data, error: null };
    }
  } catch (err) {
    cachedProbe = { online: false, health: null, error: String(err) };
  }
  cachedProbeAt = Date.now();
  return cachedProbe;
}

async function hasOffscreenDocument() {
  const offscreenUrl = chrome.runtime.getURL(OFFSCREEN_PATH);
  if (typeof chrome.runtime.getContexts === "function") {
    const contexts = await chrome.runtime.getContexts({
      contextTypes: ["OFFSCREEN_DOCUMENT"],
      documentUrls: [offscreenUrl],
    });
    return contexts.length > 0;
  }
  const matchedClients = await self.clients.matchAll();
  return matchedClients.some((c) => c.url === offscreenUrl);
}

async function ensureOffscreenDocument() {
  if (await hasOffscreenDocument()) return;
  if (creatingOffscreen) {
    await creatingOffscreen;
    return;
  }
  creatingOffscreen = chrome.offscreen
    .createDocument({
      url: OFFSCREEN_PATH,
      reasons: ["WORKERS"],
      justification: "Run local ONNX Runtime Web spoiler detection in WebGPU/WASM",
    })
    .finally(() => {
      creatingOffscreen = null;
    });
  await creatingOffscreen;
}

async function closeOffscreenDocument() {
  if (!(await hasOffscreenDocument())) return;
  try {
    await chrome.offscreen.closeDocument();
  } catch (_) {
    // Ignore if already closed.
  }
}

async function sendToOffscreen(payload) {
  await ensureOffscreenDocument();
  return chrome.runtime.sendMessage({ ...payload, target: "offscreen" });
}

async function getBrowserEngineStatus({ init = false, forceReinit = false } = {}) {
  const { browserModelPreference } = await getSettings();
  const payload = {
    type: "OFFSCREEN_STATUS",
    browserModelPreference: browserModelPreference || "auto",
    init,
    forceReinit,
  };
  let resp = await sendToOffscreen(payload);
  if (!resp || !resp.ok) {
    throw new Error((resp && resp.error) || "Offscreen status failed");
  }
  if (init && resp.status && !resp.status.ready && resp.status.staleAbort) {
    await closeOffscreenDocument();
    resp = await sendToOffscreen(payload);
    if (!resp || !resp.ok) {
      throw new Error((resp && resp.error) || "Offscreen status retry failed");
    }
  }
  return resp.status;
}

async function classifyWithBrowserEngine(items) {
  const settings = await getSettings();
  const browserModelPreference = settings.browserModelPreference || "auto";
  // Let offscreen resolve the authoritative threshold for whichever browser model actually runs.
  const resp = await sendToOffscreen({
    type: "OFFSCREEN_CLASSIFY_BATCH",
    items,
    threshold: undefined,
    modelThresholds: settings.modelThresholds || null,
    browserModelPreference,
  });
  if (!resp || !resp.ok || !resp.data) {
    throw new Error((resp && resp.error) || "Browser classification failed");
  }
  return resp.data;
}

function updateActionBadge(status) {
  if (!chrome.action || !chrome.action.setBadgeText) return;
  if (status === ENGINE_STATUS.SERVER_OFF) {
    chrome.action.setBadgeText({ text: "OFF" });
    chrome.action.setBadgeBackgroundColor({ color: "#fb7185" });
  } else {
    chrome.action.setBadgeText({ text: "" });
  }
}

function isDownloadingPhase(downloadProgress) {
  const phase = downloadProgress && downloadProgress.phase;
  return phase === "downloading" || phase === "verifying" || phase === "initializing";
}

async function resolveEngineStatus({
  force = false,
  forceReinit = false,
  initBrowser = true,
} = {}) {
  const { enginePreference } = await getSettings();
  const pref = enginePreference || "browser";

  if (pref === "browser") {
    try {
      const st = await getBrowserEngineStatus({ init: initBrowser, forceReinit });
      if (st && st.ready) {
        return {
          status: ENGINE_STATUS.BROWSER_MODE,
          activeModel: st.activeModel,
          browserRuntime: st.runtime,
          probeMs: st.probeMs,
          crossOriginIsolated: !!st.crossOriginIsolated,
          wasmThreads: st.wasmThreads ?? 1,
          browserStats: st.stats,
          downloadProgress: st.downloadProgress || null,
          enginePreference: pref,
          localOnline: false,
          browserReady: true,
          health: null,
          error: null,
        };
      }
      const downloading = !!(st && isDownloadingPhase(st.downloadProgress));
      return {
        status: downloading ? ENGINE_STATUS.DOWNLOADING : ENGINE_STATUS.SERVER_OFF,
        activeModel: (st && st.downloadProgress && st.downloadProgress.modelId) || "danganguard",
        crossOriginIsolated: !!(st && st.crossOriginIsolated),
        wasmThreads: (st && st.wasmThreads) ?? 1,
        downloadProgress: (st && st.downloadProgress) || null,
        enginePreference: pref,
        localOnline: false,
        browserReady: false,
        health: null,
        error: downloading ? null : (st && st.error) || "Browser model failed to initialize",
      };
    } catch (err) {
      return {
        status: ENGINE_STATUS.SERVER_OFF,
        activeModel: "danganguard",
        enginePreference: pref,
        localOnline: false,
        browserReady: false,
        health: null,
        error: String(err),
      };
    }
  }

  const probe = await probeLocalServer(force);
  if (probe.online) {
    return {
      status: ENGINE_STATUS.LOCAL_SERVER,
      activeModel: "danganguard-heavy",
      enginePreference: pref,
      localOnline: true,
      browserReady: false,
      health: probe.health,
      error: null,
    };
  }

  if (pref === "auto" && initBrowser) {
    try {
      const st = await getBrowserEngineStatus({ init: true, forceReinit });
      if (st && st.ready) {
        return {
          status: ENGINE_STATUS.BROWSER_MODE,
          activeModel: st.activeModel,
          browserRuntime: st.runtime,
          probeMs: st.probeMs,
          crossOriginIsolated: !!st.crossOriginIsolated,
          wasmThreads: st.wasmThreads ?? 1,
          browserStats: st.stats,
          downloadProgress: st.downloadProgress || null,
          enginePreference: pref,
          localOnline: false,
          browserReady: true,
          health: null,
          error: null,
        };
      }
      const downloading = !!(st && isDownloadingPhase(st.downloadProgress));
      return {
        status: downloading ? ENGINE_STATUS.DOWNLOADING : ENGINE_STATUS.SERVER_OFF,
        activeModel:
          (st && st.downloadProgress && st.downloadProgress.modelId) || "danganguard-heavy",
        crossOriginIsolated: !!(st && st.crossOriginIsolated),
        wasmThreads: (st && st.wasmThreads) ?? 1,
        downloadProgress: (st && st.downloadProgress) || null,
        enginePreference: pref,
        localOnline: false,
        browserReady: false,
        health: null,
        error: downloading ? null : (st && st.error) || probe.error,
      };
    } catch (err) {
      return {
        status: ENGINE_STATUS.SERVER_OFF,
        activeModel: "danganguard-heavy",
        enginePreference: pref,
        localOnline: false,
        browserReady: false,
        health: null,
        error: String(err),
      };
    }
  }

  return {
    status: ENGINE_STATUS.SERVER_OFF,
    activeModel: "danganguard-heavy",
    enginePreference: pref,
    localOnline: false,
    browserReady: false,
    health: null,
    error: probe.error,
  };
}

async function checkForUpdate({ force = false } = {}) {
  const manifest = chrome.runtime.getManifest && chrome.runtime.getManifest();
  const currentVersion = (manifest && manifest.version) || "1.0.0";
  const releasesUrl = globalThis.DG_CONFIG.GITHUB_RELEASES_URL || "";
  const now = Date.now();

  if (!force) {
    const stored = await chrome.storage.local.get({ [UPDATE_STORAGE_KEY]: null });
    const cached = stored[UPDATE_STORAGE_KEY];
    if (
      cached &&
      cached.currentVersion === currentVersion &&
      typeof cached.checkedAt === "number" &&
      now - cached.checkedAt < UPDATE_CHECK_TTL_MS
    ) {
      return cached;
    }
  }

  try {
    const res = await fetchWithTimeout(
      UPDATE_CHECK_URL,
      {
        method: "GET",
        cache: "no-store",
        headers: { Accept: "application/vnd.github+json" },
      },
      UPDATE_TIMEOUT_MS
    );
    if (res.status === 404) {
      const state = {
        status: "up_to_date",
        currentVersion,
        latestVersion: currentVersion,
        releaseUrl: releasesUrl,
        notes: [],
        checkedAt: now,
        error: null,
      };
      await chrome.storage.local.set({ [UPDATE_STORAGE_KEY]: state });
      return state;
    }
    if (!res.ok) {
      const state = {
        status: "unavailable",
        currentVersion,
        latestVersion: null,
        releaseUrl: releasesUrl,
        notes: [],
        checkedAt: now,
        error: `HTTP ${res.status}`,
      };
      await chrome.storage.local.set({ [UPDATE_STORAGE_KEY]: state });
      return state;
    }
    const data = await res.json();
    const rawTag =
      typeof data.tag_name === "string"
        ? data.tag_name.trim()
        : typeof data.version === "string"
          ? data.version.trim()
          : "";
    const latestVersion = rawTag.replace(/^v/i, "");
    const hasUpdate = !!(latestVersion && compareSemver(latestVersion, currentVersion) > 0);
    const notes = Array.isArray(data.notes)
      ? data.notes.map((n) => String(n))
      : typeof data.body === "string"
        ? data.body
            .split(/\r?\n/)
            .map((line) => line.replace(/^[-*•]\s*/, "").trim())
            .filter(Boolean)
            .slice(0, 8)
        : [];
    const state = {
      status: hasUpdate ? "update_available" : "up_to_date",
      currentVersion,
      latestVersion: latestVersion || currentVersion,
      releaseUrl:
        typeof data.html_url === "string" && data.html_url.startsWith("https://")
          ? data.html_url
          : releasesUrl,
      notes,
      checkedAt: now,
      error: null,
    };
    await chrome.storage.local.set({ [UPDATE_STORAGE_KEY]: state });
    return state;
  } catch (err) {
    return {
      status: "unavailable",
      currentVersion,
      latestVersion: null,
      releaseUrl: releasesUrl,
      notes: [],
      checkedAt: now,
      error: String(err),
    };
  }
}

function recordSpoilerBlocked(key) {
  const cleanKey = typeof key === "string" ? key.trim() : "";
  if (!cleanKey) return Promise.resolve({ totalBlocked: 0, counted: false });
  const run = async () => {
    const stored = await chrome.storage.local.get({
      [BLOCKED_STATS_KEY]: { totalBlocked: 0, recentKeys: [] },
    });
    const prev = stored[BLOCKED_STATS_KEY] || { totalBlocked: 0, recentKeys: [] };
    const totalBlocked = Number.isFinite(prev.totalBlocked) ? prev.totalBlocked : 0;
    const recentKeys = Array.isArray(prev.recentKeys) ? prev.recentKeys.slice() : [];
    if (recentKeys.includes(cleanKey)) {
      return { totalBlocked, counted: false };
    }
    recentKeys.push(cleanKey);
    if (recentKeys.length > BLOCKED_RECENT_KEYS_MAX) {
      recentKeys.splice(0, recentKeys.length - BLOCKED_RECENT_KEYS_MAX);
    }
    const nextTotal = totalBlocked + 1;
    await chrome.storage.local.set({
      [BLOCKED_STATS_KEY]: { totalBlocked: nextTotal, recentKeys },
    });
    return { totalBlocked: nextTotal, counted: true };
  };
  const next = blockedStatsChain.then(run, run);
  blockedStatsChain = next.catch(() => {});
  return next;
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (!msg || !msg.type || msg.target === "offscreen") return false;

  if (msg.type === "GET_ENGINE_STATUS") {
    resolveEngineStatus({
      force: !!msg.force,
      forceReinit: !!msg.forceReinit,
      initBrowser: msg.initBrowser !== false,
    })
      .then((engine) => {
        updateActionBadge(engine.status);
        sendResponse({ ok: true, engine });
      })
      .catch((err) => {
        updateActionBadge(ENGINE_STATUS.SERVER_OFF);
        sendResponse({ ok: false, error: String(err) });
      });
    return true;
  }

  if (msg.type === "CHECK_UPDATE") {
    checkForUpdate({ force: !!msg.force })
      .then((update) => sendResponse({ ok: true, update }))
      .catch((err) => sendResponse({ ok: false, error: String(err) }));
    return true;
  }

  if (msg.type === "RECORD_SPOILER_BLOCKED") {
    recordSpoilerBlocked(msg.key)
      .then((res) => sendResponse({ ok: true, ...res }))
      .catch((err) => sendResponse({ ok: false, error: String(err) }));
    return true;
  }

  if (msg.type === "HEALTH") {
    resolveEngineStatus({ force: true })
      .then((engine) => {
        updateActionBadge(engine.status);
        sendResponse({
          ok: engine.localOnline,
          data: engine.health,
          engine,
          error: engine.error,
        });
      })
      .catch((err) => {
        updateActionBadge(ENGINE_STATUS.SERVER_OFF);
        sendResponse({ ok: false, error: String(err) });
      });
    return true;
  }

  if (msg.type === "CLASSIFY_BATCH") {
    const items = msg.items || [];

    (async () => {
      const settings = await getSettings();
      const pref = settings.enginePreference || "browser";

      if (pref === "browser") {
        try {
          const data = await classifyWithBrowserEngine(items);
          updateActionBadge(ENGINE_STATUS.BROWSER_MODE);
          sendResponse({
            ok: true,
            data,
            engineStatus: ENGINE_STATUS.BROWSER_MODE,
            activeModel: data.activeModel,
            runtime: data.runtime,
          });
        } catch (err) {
          updateActionBadge(ENGINE_STATUS.SERVER_OFF);
          sendResponse({
            ok: false,
            offline: true,
            engineStatus: ENGINE_STATUS.SERVER_OFF,
            error: String(err),
          });
        }
        return;
      }

      const base = await getServerUrl(settings.serverUrl);
      const localThreshold = getEffectiveThreshold(settings, "danganguard-heavy");

      try {
        const res = await fetchWithTimeout(
          `${base}/classify`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ items, threshold: localThreshold }),
          },
          CLASSIFY_TIMEOUT_MS
        );
        if (!res.ok) {
          throw new Error(`HTTP ${res.status}`);
        }
        const data = await res.json();
        updateActionBadge(ENGINE_STATUS.LOCAL_SERVER);
        cachedProbe = {
          online: true,
          health: cachedProbe ? cachedProbe.health : null,
          error: null,
        };
        cachedProbeAt = Date.now();
        sendResponse({
          ok: true,
          data,
          engineStatus: ENGINE_STATUS.LOCAL_SERVER,
          activeModel: "danganguard-heavy",
        });
      } catch (err) {
        cachedProbe = { online: false, health: null, error: String(err) };
        cachedProbeAt = Date.now();
        if (pref === "auto") {
          try {
            const data = await classifyWithBrowserEngine(items);
            updateActionBadge(ENGINE_STATUS.BROWSER_MODE);
            sendResponse({
              ok: true,
              data,
              engineStatus: ENGINE_STATUS.BROWSER_MODE,
              activeModel: data.activeModel,
              runtime: data.runtime,
            });
            return;
          } catch (browserErr) {
            updateActionBadge(ENGINE_STATUS.SERVER_OFF);
            sendResponse({
              ok: false,
              offline: true,
              engineStatus: ENGINE_STATUS.SERVER_OFF,
              error: String(browserErr),
            });
            return;
          }
        }
        updateActionBadge(ENGINE_STATUS.SERVER_OFF);
        sendResponse({
          ok: false,
          offline: true,
          engineStatus: ENGINE_STATUS.SERVER_OFF,
          error: String(err),
        });
      }
    })();
    return true;
  }

  if (msg.type === "SUBMIT_REPORT") {
    submitReport(msg.payload)
      .then((res) => sendResponse({ ok: true, ...res }))
      .catch((err) => sendResponse({ ok: false, error: String(err) }));
    return true;
  }

  if (msg.type === "REMOVE_REPORT") {
    removeReport(msg.payload)
      .then((res) => sendResponse({ ok: true, ...res }))
      .catch((err) => sendResponse({ ok: false, error: String(err) }));
    return true;
  }

  return false;
});

/**
 * Single pluggable report sink.
 * Default: deduplicated local storage under `dr2g_reports` + silent local-server mirror when online.
 */
async function submitReport(payload) {
  if (!payload || (payload.verdict !== "fp" && payload.verdict !== "fn")) {
    throw new Error("Invalid report payload");
  }
  const report = {
    verdict: payload.verdict,
    tweet_url: String(payload.tweet_url || ""),
    media_url: String(payload.media_url || ""),
    media_key: String(payload.media_key || ""),
    kind: String(payload.kind || "photo"),
    score:
      typeof payload.score === "number" && Number.isFinite(payload.score)
        ? payload.score
        : null,
    threshold:
      typeof payload.threshold === "number" && Number.isFinite(payload.threshold)
        ? payload.threshold
        : null,
    model_id: String(payload.model_id || "danganguard"),
    backend: String(payload.backend || "unknown"),
    ts: String(payload.ts || new Date().toISOString()),
  };

  const dedupKey = `${report.media_key}::${report.verdict}`;
  const stored = await chrome.storage.local.get({ [REPORTS_STORAGE_KEY]: [] });
  const existing = Array.isArray(stored[REPORTS_STORAGE_KEY]) ? stored[REPORTS_STORAGE_KEY] : [];
  const filtered = existing.filter(
    (r) => r && `${r.media_key || ""}::${r.verdict || ""}` !== dedupKey
  );
  filtered.push(report);
  const capped =
    filtered.length > REPORTS_MAX_ITEMS
      ? filtered.slice(filtered.length - REPORTS_MAX_ITEMS)
      : filtered;
  await chrome.storage.local.set({ [REPORTS_STORAGE_KEY]: capped });

  let mirrored = false;
  try {
    const settings = await getSettings();
    if ((settings.enginePreference || "browser") !== "browser" && cachedProbe && cachedProbe.online) {
      const base = await getServerUrl(settings.serverUrl);
      const res = await fetchWithTimeout(
        `${base}/feedback`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(report),
        },
        FEEDBACK_TIMEOUT_MS
      );
      mirrored = res.ok;
    }
  } catch (_) {
    // Silent fallback to chrome.storage.local when local server is offline or disabled.
  }

  return { count: capped.length, mirrored };
}

async function removeReport(payload) {
  const mediaKey = String((payload && payload.media_key) || "");
  const verdict =
    payload && (payload.verdict === "fp" || payload.verdict === "fn") ? payload.verdict : "";
  if (!mediaKey) {
    throw new Error("Invalid report key");
  }
  const stored = await chrome.storage.local.get({ [REPORTS_STORAGE_KEY]: [] });
  const existing = Array.isArray(stored[REPORTS_STORAGE_KEY]) ? stored[REPORTS_STORAGE_KEY] : [];
  const filtered = existing.filter((r) => {
    if (!r || String(r.media_key || "") !== mediaKey) return true;
    if (verdict && r.verdict !== verdict) return true;
    return false;
  });
  await chrome.storage.local.set({ [REPORTS_STORAGE_KEY]: filtered });
  return { count: filtered.length };
}
