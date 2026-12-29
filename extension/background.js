importScripts("config.js");

const {
  COMPANION_HEALTH_TIMEOUT_MS,
  REPORT_API_URL,
  ENGINE_STATUS,
  DEFAULT_SETTINGS,
  getEffectiveThreshold,
  migrateSettings,
  getMigratedStoragePatch,
  parseCompanionUrl,
} = globalThis.DG_CONFIG;
const PROBE_CACHE_TTL_MS = 2000;
const COMPANION_CLASSIFY_TIMEOUT_MS = 15000;
const OFFSCREEN_PATH = "offscreen.html";
const REPORTS_STORAGE_KEY = "dr2g_reports";
const REPORTS_MAX_ITEMS = 500;
const REPORT_API_TIMEOUT_MS = 6000;
const BLOCKED_STATS_KEY = "dr2g_blocked_stats";
const BLOCKED_RECENT_KEYS_MAX = 200;
const PENDING_CHANGELOG_VERSION_KEY = "dr2g_pending_changelog_version";

let cachedProbe = null;
let cachedProbeAt = 0;
let cachedProbeUrl = "";
let creatingOffscreen = null;
let blockedStatsChain = Promise.resolve();
let reportsStorageChain = Promise.resolve();
let latestDownloadProgress = null;
const xTabIds = new Set();

if (chrome.runtime && chrome.runtime.onInstalled) {
  chrome.runtime.onInstalled.addListener((details) => {
    if (details && details.reason === "update") {
      const manifest = chrome.runtime.getManifest && chrome.runtime.getManifest();
      const version = (manifest && manifest.version) || "";
      if (version) {
        chrome.storage.local.set({ [PENDING_CHANGELOG_VERSION_KEY]: version });
      }
    }
  });
}

if (chrome.tabs && chrome.tabs.onRemoved) {
  chrome.tabs.onRemoved.addListener((tabId) => {
    xTabIds.delete(tabId);
  });
}

function broadcastDownloadProgress(progress) {
  latestDownloadProgress = progress;
  if (!chrome.tabs || !chrome.tabs.sendMessage) return;
  for (const tabId of Array.from(xTabIds)) {
    try {
      chrome.tabs.sendMessage(tabId, { type: "DOWNLOAD_PROGRESS", progress }, () => {
        const err = chrome.runtime.lastError;
        if (err && !/message port closed/i.test(String(err.message || ""))) {
          xTabIds.delete(tabId);
        }
      });
    } catch (_) {
      xTabIds.delete(tabId);
    }
  }
}

async function getSettings() {
  const raw = await chrome.storage.local.get(DEFAULT_SETTINGS);
  const { settings, migrated } = migrateSettings(raw);
  if (migrated) {
    await chrome.storage.local.set(getMigratedStoragePatch(settings));
  }
  return settings;
}

async function hasCompanionPermission(companionUrl) {
  if (!chrome.permissions || typeof chrome.permissions.contains !== "function") {
    return false;
  }
  const parsed = parseCompanionUrl(companionUrl);
  if (!parsed) return false;
  try {
    return await chrome.permissions.contains({ origins: [parsed.originPattern] });
  } catch (_) {
    return false;
  }
}

async function probeCompanionApp(companionUrl, force = false) {
  const parsed = parseCompanionUrl(companionUrl);
  if (!parsed) {
    return { online: false, health: null, error: "Invalid companion URL" };
  }
  const now = Date.now();
  if (
    !force &&
    cachedProbe &&
    cachedProbeUrl === parsed.baseUrl &&
    now - cachedProbeAt < PROBE_CACHE_TTL_MS
  ) {
    return cachedProbe;
  }
  try {
    const res = await fetchWithTimeout(
      `${parsed.baseUrl}/health`,
      { method: "GET" },
      COMPANION_HEALTH_TIMEOUT_MS
    );
    if (!res.ok) {
      cachedProbe = { online: false, health: null, error: `HTTP ${res.status}` };
    } else {
      const data = await res.json();
      cachedProbe = { online: true, health: data, error: null };
    }
  } catch (err) {
    cachedProbe = { online: false, health: null, error: String(err) };
  }
  cachedProbeUrl = parsed.baseUrl;
  cachedProbeAt = Date.now();
  return cachedProbe;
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
  const settings = await getSettings();
  const companionEnabled = !!settings.useCompanionApp;
  let companionPermitted = false;
  if (companionEnabled) {
    companionPermitted = await hasCompanionPermission(settings.companionUrl);
    if (companionPermitted) {
      const probe = await probeCompanionApp(settings.companionUrl, force);
      if (probe.online) {
        return {
          status: ENGINE_STATUS.LOCAL_SERVER,
          activeModel: "danganguard-heavy",
          browserRuntime: "local",
          localOnline: true,
          companionEnabled: true,
          companionPermitted: true,
          companionOnline: true,
          health: probe.health,
          browserReady: false,
          error: null,
        };
      }
    }
  }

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
        companionEnabled,
        companionPermitted,
        companionOnline: false,
        browserReady: true,
        error: null,
      };
    }
    const effectiveProgress =
      st && isDownloadingPhase(st.downloadProgress)
        ? st.downloadProgress
        : isDownloadingPhase(latestDownloadProgress)
          ? latestDownloadProgress
          : (st && st.downloadProgress) || null;
    const downloading = !!isDownloadingPhase(effectiveProgress);
    return {
      status: downloading ? ENGINE_STATUS.DOWNLOADING : ENGINE_STATUS.SERVER_OFF,
      activeModel: (effectiveProgress && effectiveProgress.modelId) || "danganguard",
      crossOriginIsolated: !!(st && st.crossOriginIsolated),
      wasmThreads: (st && st.wasmThreads) ?? 1,
      downloadProgress: effectiveProgress,
      companionEnabled,
      companionPermitted,
      companionOnline: false,
      browserReady: false,
      error: downloading ? null : (st && st.error) || "Browser model failed to initialize",
    };
  } catch (err) {
    return {
      status: ENGINE_STATUS.SERVER_OFF,
      activeModel: "danganguard",
      companionEnabled,
      companionPermitted,
      companionOnline: false,
      browserReady: false,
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

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || !msg.type || msg.target === "offscreen") return false;

  if (sender && sender.tab && typeof sender.tab.id === "number") {
    const tabUrl = sender.url || (sender.tab && sender.tab.url) || "";
    if (!tabUrl.startsWith("chrome-extension://")) {
      xTabIds.add(sender.tab.id);
    }
  }

  if (msg.type === "OFFSCREEN_PROGRESS" && msg.progress) {
    broadcastDownloadProgress(msg.progress);
    return false;
  }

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

  if (msg.type === "RECORD_SPOILER_BLOCKED") {
    recordSpoilerBlocked(msg.key)
      .then((res) => sendResponse({ ok: true, ...res }))
      .catch((err) => sendResponse({ ok: false, error: String(err) }));
    return true;
  }

  if (msg.type === "CLASSIFY_BATCH") {
    const items = msg.items || [];

    (async () => {
      const settings = await getSettings();
      const parsedCompanion = settings.useCompanionApp
        ? parseCompanionUrl(settings.companionUrl)
        : null;
      if (parsedCompanion && (await hasCompanionPermission(parsedCompanion.baseUrl))) {
        const localThreshold = getEffectiveThreshold(settings, "danganguard-heavy");
        try {
          const res = await fetchWithTimeout(
            `${parsedCompanion.baseUrl}/classify`,
            {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ items, threshold: localThreshold }),
            },
            COMPANION_CLASSIFY_TIMEOUT_MS
          );
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          const data = await res.json();
          cachedProbe = {
            online: true,
            health: cachedProbe && cachedProbeUrl === parsedCompanion.baseUrl ? cachedProbe.health : null,
            error: null,
          };
          cachedProbeUrl = parsedCompanion.baseUrl;
          cachedProbeAt = Date.now();
          updateActionBadge(ENGINE_STATUS.LOCAL_SERVER);
          sendResponse({
            ok: true,
            data,
            engineStatus: ENGINE_STATUS.LOCAL_SERVER,
            activeModel: "danganguard-heavy",
            runtime: "local",
          });
          return;
        } catch (err) {
          cachedProbe = { online: false, health: null, error: String(err) };
          cachedProbeUrl = parsedCompanion.baseUrl;
          cachedProbeAt = Date.now();
        }
      }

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
    })();
    return true;
  }

  if (msg.type === "SUBMIT_REPORT") {
    submitReport(msg.payload)
      .then((res) => sendResponse({ ...res, ok: res.ok !== false }))
      .catch((err) => sendResponse({ ok: false, error: String(err) }));
    return true;
  }

  if (msg.type === "REMOVE_REPORT") {
    removeReport(msg.payload)
      .then((res) => sendResponse({ ...res, ok: res.ok !== false }))
      .catch((err) => sendResponse({ ok: false, error: String(err) }));
    return true;
  }

  return false;
});

/**
 * Submit a user-initiated false-positive or missed-spoiler report to the
 * Cloudflare Worker + D1 endpoint and persist a deduplicated copy locally
 * under `dr2g_reports`.
 */
function enqueueReportsStorageUpdate(fn) {
  const next = reportsStorageChain.then(fn, fn);
  reportsStorageChain = next.catch(() => {});
  return next;
}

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

  const manifest = chrome.runtime.getManifest && chrome.runtime.getManifest();
  const extVersion = (manifest && manifest.version) || "unknown";
  const remoteReportBase = typeof REPORT_API_URL === "string" ? REPORT_API_URL.trim().replace(/\/+$/, "") : "";
  let uploaded = false;
  let uploadStatus = null;
  if (remoteReportBase) {
    try {
      const res = await fetchWithTimeout(
        `${remoteReportBase}/v1/report`,
        {
          method: "POST",
          credentials: "omit",
          headers: {
            "Content-Type": "application/json",
            "X-DG-Client": `danganguard-ext/${extVersion}`,
          },
          body: JSON.stringify({ ...report, ext_version: extVersion }),
        },
        REPORT_API_TIMEOUT_MS
      );
      uploadStatus = res.status;
      if (!res.ok) {
        const uploadError =
          res.status === 429 ? "rate_limited" : res.status === 503 ? "busy" : `http_${res.status}`;
        return { ok: false, uploaded: false, uploadStatus, uploadError };
      }
      uploaded = true;
    } catch (err) {
      console.warn("[danganguard] report upload failed:", err);
      return { ok: false, uploaded: false, uploadStatus: null, uploadError: "unreachable" };
    }
  }

  const count = await enqueueReportsStorageUpdate(async () => {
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
    return capped.length;
  });

  return { ok: true, count, uploaded, uploadStatus };
}

async function removeReport(payload) {
  const mediaKey = String((payload && payload.media_key) || "");
  const verdict =
    payload && (payload.verdict === "fp" || payload.verdict === "fn") ? payload.verdict : "";
  if (!mediaKey) {
    throw new Error("Invalid report key");
  }

  const remoteReportBase = typeof REPORT_API_URL === "string" ? REPORT_API_URL.trim().replace(/\/+$/, "") : "";
  if (remoteReportBase) {
    try {
      const manifest = chrome.runtime.getManifest && chrome.runtime.getManifest();
      const extVersion = (manifest && manifest.version) || "unknown";
      const res = await fetchWithTimeout(
        `${remoteReportBase}/v1/report`,
        {
          method: "DELETE",
          credentials: "omit",
          headers: {
            "Content-Type": "application/json",
            "X-DG-Client": `danganguard-ext/${extVersion}`,
          },
          body: JSON.stringify({ media_key: mediaKey, verdict }),
        },
        REPORT_API_TIMEOUT_MS
      );
      if (!res.ok) {
        const uploadError =
          res.status === 429 ? "rate_limited" : res.status === 503 ? "busy" : `http_${res.status}`;
        return { ok: false, uploadStatus: res.status, uploadError };
      }
    } catch (err) {
      console.warn("[danganguard] report delete failed:", err);
      return { ok: false, uploadStatus: null, uploadError: "unreachable" };
    }
  }

  const count = await enqueueReportsStorageUpdate(async () => {
    const stored = await chrome.storage.local.get({ [REPORTS_STORAGE_KEY]: [] });
    const existing = Array.isArray(stored[REPORTS_STORAGE_KEY]) ? stored[REPORTS_STORAGE_KEY] : [];
    const filtered = existing.filter((r) => {
      if (!r || String(r.media_key || "") !== mediaKey) return true;
      if (verdict && r.verdict !== verdict) return true;
      return false;
    });
    await chrome.storage.local.set({ [REPORTS_STORAGE_KEY]: filtered });
    return filtered.length;
  });

  return { ok: true, count };
}
