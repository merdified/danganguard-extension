const {
  DEFAULT_SETTINGS,
  ENGINE_STATUS,
  DR2_CAST_KEYWORDS,
  CHANGELOG,
  GITHUB_RELEASES_URL,
  DONATE_URL,
  DONATE_PROMPT_THRESHOLD,
  getModelSpec,
  getPresetThreshold,
  getEffectiveThreshold,
  getEffectivePreset,
  formatThreshold,
  normalizeHandle,
  normalizeKeyword,
  migrateSettings,
} = globalThis.DG_CONFIG;

const el = (id) => document.getElementById(id);
const TOGGLE_IDS = [
  "enabled",
  "blurTweetText",
  "keywordFilterEnabled",
  "useDr2CastPreset",
  "showPresetThresholds",
  "showBadges",
  "hideWhileScanning",
  "includeVideoThumbs",
  "multiFrameVideo",
  "includeCardImages",
];

let currentSettings = { ...DEFAULT_SETTINGS };
let currentModelId = "danganguard";
let clearConfirmTimer = null;
let clearConfirmArmed = false;

const BROWSER_MODEL_HINTS = {
  auto: "Picks WebGPU when fast, otherwise falls back to multi-threaded CPU.",
  danganguard: "Runs in the browser on your GPU (~61 MB). Fast.",
  "danganguard-cpu": "Runs in the browser on your CPU (~31 MB). Smaller, slower.",
};

const LOCAL_SERVER_HINTS = {
  browser: "Off. Runs entirely in your browser with no local server needed.",
  auto: "Uses the local CUDA server at 127.0.0.1:8765 if running, else browser.",
  local: "Requires the local CUDA server at 127.0.0.1:8765 (best accuracy).",
};

function formatMb(bytes) {
  return (bytes / (1024 * 1024)).toFixed(1);
}

function renderDownloadProgress(progress) {
  const banner = el("downloadBanner");
  const label = el("downloadLabel");
  const pctEl = el("downloadPct");
  const bar = el("downloadBar");
  if (!banner || !label || !pctEl || !bar) return;

  if (!progress || !progress.phase || progress.phase === "idle" || progress.phase === "ready" || progress.phase === "error") {
    banner.classList.add("hidden");
    return;
  }

  const name = progress.modelId || "model";
  banner.classList.remove("hidden");

  if (progress.phase === "downloading") {
    const pct = Number.isFinite(progress.percent) ? Math.min(100, Math.max(0, progress.percent)) : 0;
    const sizeText =
      progress.totalBytes > 0
        ? ` (${formatMb(progress.receivedBytes || 0)} / ${formatMb(progress.totalBytes)} MB)`
        : "";
    label.textContent = `Downloading ${name}${sizeText}…`;
    pctEl.textContent = `${pct}%`;
    bar.value = pct;
    return;
  }

  if (progress.phase === "verifying") {
    label.textContent = `Verifying ${name} checksum…`;
    pctEl.textContent = "100%";
    bar.value = 100;
    return;
  }

  if (progress.phase === "initializing") {
    label.textContent = `Initializing ${name}…`;
    pctEl.textContent = "…";
    bar.removeAttribute("value");
  }
}

function syncModelPickerUI() {
  const select = el("modelSelect");
  const hint = el("modelHint");
  const localSelect = el("localServerSelect");
  const localHint = el("localServerHint");

  const browserPref = ["danganguard", "danganguard-cpu"].includes(
    currentSettings.browserModelPreference
  )
    ? currentSettings.browserModelPreference
    : "auto";
  const enginePref = ["browser", "auto", "local"].includes(currentSettings.enginePreference)
    ? currentSettings.enginePreference
    : "browser";

  if (select) {
    select.value = browserPref;
    select.disabled = enginePref === "local";
  }
  if (hint) {
    hint.textContent =
      enginePref === "local"
        ? "Disabled while Local server only is selected under Advanced."
        : BROWSER_MODEL_HINTS[browserPref] || BROWSER_MODEL_HINTS.auto;
  }
  if (localSelect) {
    localSelect.value = enginePref;
  }
  if (localHint) {
    localHint.textContent = LOCAL_SERVER_HINTS[enginePref] || LOCAL_SERVER_HINTS.browser;
  }
}

function capitalize(str) {
  return str ? str.charAt(0).toUpperCase() + str.slice(1) : "";
}

const PRESET_HINTS = {
  strict: {
    text: "Hides more, but may hide unrelated media too.",
    placement: "tooltip-start",
  },
  balanced: {
    text: "Recommended. Good balance for most people.",
    placement: "tooltip-center",
  },
  relaxed: {
    text: "Hides less, but may miss some spoilers.",
    placement: "tooltip-end",
  },
};

function renderPresets(modelId, activePreset, threshold) {
  const bar = el("presetBar");
  const spec = getModelSpec(modelId);
  bar.textContent = "";

  for (const key of spec.visiblePresets || []) {
    const hint = PRESET_HINTS[key];
    const wrap = document.createElement("div");
    wrap.className = `tooltip tooltip-top ${hint ? hint.placement : ""} flex-1`;
    if (hint) wrap.dataset.tip = hint.text;

    const btn = document.createElement("button");
    btn.type = "button";
    const targetVal = Number(spec.presets[key]);
    const isMatch =
      (activePreset && activePreset !== "custom" && activePreset === key) ||
      Math.abs(Number(threshold) - targetVal) < 0.00015;
    const presetName = capitalize(key);
    const showThr = !!currentSettings.showPresetThresholds;
    const baseBtn = showThr
      ? "btn btn-sm join-item w-full font-normal flex-col gap-0.5 py-1.5 h-auto leading-none"
      : "btn btn-sm join-item w-full font-normal";
    btn.className = isMatch
      ? `${baseBtn} btn-soft btn-primary`
      : `${baseBtn} text-base-content/70`;
    btn.setAttribute("aria-pressed", String(isMatch));
    if (showThr) {
      const nameSpan = document.createElement("span");
      nameSpan.textContent = presetName;
      const thrSpan = document.createElement("span");
      thrSpan.className = "text-[10px] font-mono tabular-nums opacity-65";
      thrSpan.textContent = formatThreshold(targetVal);
      btn.appendChild(nameSpan);
      btn.appendChild(thrSpan);
    } else {
      btn.textContent = presetName;
    }
    if (hint) btn.setAttribute("aria-label", `${presetName} (${formatThreshold(targetVal)}): ${hint.text}`);
    btn.addEventListener("click", () => {
      const modelIds = Object.keys(DEFAULT_SETTINGS.modelPresets || {});
      const nextThresholds = { ...DEFAULT_SETTINGS.modelThresholds };
      const nextPresets = { ...DEFAULT_SETTINGS.modelPresets };
      for (const id of modelIds) {
        nextThresholds[id] = getPresetThreshold(id, key);
        nextPresets[id] = key;
      }
      const patch = { modelThresholds: nextThresholds, modelPresets: nextPresets };
      if (Object.prototype.hasOwnProperty.call(nextThresholds, "danganguard")) {
        patch.threshold = nextThresholds.danganguard;
        patch.preset = key;
        currentSettings.threshold = nextThresholds.danganguard;
        currentSettings.preset = key;
      }
      currentSettings.modelThresholds = nextThresholds;
      currentSettings.modelPresets = nextPresets;
      syncThresholdUI();
      chrome.storage.local.set(patch);
    });
    wrap.appendChild(btn);
    bar.appendChild(wrap);
  }
}

function syncThresholdUI() {
  const thr = getEffectiveThreshold(currentSettings, currentModelId);
  const preset = getEffectivePreset(currentSettings, currentModelId);
  el("threshold").value = String(thr);
  renderPresets(currentModelId, preset, thr);
}

function renderDr2PresetPreview() {
  const countEl = el("dr2PresetCount");
  const listEl = el("dr2PresetList");
  const keywords = Array.isArray(DR2_CAST_KEYWORDS) ? DR2_CAST_KEYWORDS : [];
  if (countEl) countEl.textContent = String(keywords.length);
  if (!listEl) return;
  listEl.textContent = "";
  for (const kw of keywords) {
    const chip = document.createElement("span");
    chip.className = "badge badge-xs badge-ghost";
    chip.textContent = kw;
    listEl.appendChild(chip);
  }
}

function renderCustomKeywords(keywords) {
  const list = Array.isArray(keywords) ? keywords : [];
  const summaryEl = el("customKeywordSummary");
  if (summaryEl) summaryEl.textContent = String(list.length);
  const container = el("customKeywordList");
  if (!container) return;
  container.textContent = "";

  if (list.length === 0) {
    const empty = document.createElement("p");
    empty.className = "py-1 text-xs text-base-content/50";
    empty.textContent = "No custom keywords yet.";
    container.appendChild(empty);
    return;
  }

  for (const kw of list) {
    const row = document.createElement("div");
    row.className =
      "flex items-center justify-between gap-2 py-1.5 border-b border-base-300 last:border-b-0";

    const name = document.createElement("span");
    name.className = "text-xs truncate";
    name.textContent = kw;
    row.appendChild(name);

    const rm = document.createElement("button");
    rm.type = "button";
    rm.className = "btn btn-ghost btn-xs text-error";
    rm.textContent = "Remove";
    rm.title = `Remove "${kw}" from custom keywords`;
    rm.setAttribute("aria-label", `Remove ${kw} from custom keywords`);
    rm.addEventListener("click", () => {
      const next = list.filter((item) => item !== kw);
      currentSettings.customKeywords = next;
      chrome.storage.local.set({ customKeywords: next });
      renderCustomKeywords(next);
    });
    row.appendChild(rm);

    container.appendChild(row);
  }
}

function addCustomKeywords() {
  const input = el("keywordInput");
  if (!input) return;
  const parts = String(input.value || "")
    .split(",")
    .map((p) => normalizeKeyword(p))
    .filter(Boolean);
  if (parts.length === 0) {
    input.value = "";
    return;
  }
  const existing = Array.isArray(currentSettings.customKeywords)
    ? currentSettings.customKeywords
    : [];
  const next = Array.from(new Set([...existing, ...parts])).sort();
  currentSettings.customKeywords = next;
  chrome.storage.local.set({ customKeywords: next });
  input.value = "";
  renderCustomKeywords(next);
}

function renderTrustedHandles(handles) {
  const list = Array.isArray(handles) ? handles : [];
  el("trustedSummary").textContent = String(list.length);
  const container = el("trustedList");
  container.textContent = "";

  if (list.length === 0) {
    const empty = document.createElement("p");
    empty.className = "py-1 text-xs text-base-content/50";
    empty.textContent = "No trusted accounts yet.";
    container.appendChild(empty);
    return;
  }

  for (const h of list) {
    const row = document.createElement("div");
    row.className =
      "flex items-center justify-between gap-2 py-2 border-b border-base-300 last:border-b-0";

    const name = document.createElement("span");
    name.className = "text-sm truncate";
    name.textContent = `@${h}`;
    row.appendChild(name);

    const rm = document.createElement("button");
    rm.type = "button";
    rm.className = "btn btn-ghost btn-xs text-error";
    rm.textContent = "Remove";
    rm.title = `Remove @${h} from trusted accounts`;
    rm.setAttribute("aria-label", `Remove @${h} from trusted accounts`);
    rm.addEventListener("click", () => {
      const next = list.filter((item) => item !== h);
      currentSettings.trustedHandles = next;
      chrome.storage.local.set({ trustedHandles: next });
      renderTrustedHandles(next);
    });
    row.appendChild(rm);

    container.appendChild(row);
  }
}

function addTrustedHandle() {
  const input = el("handleInput");
  const normalized = normalizeHandle(input.value);
  if (!normalized) {
    input.value = "";
    return;
  }
  const existing = Array.isArray(currentSettings.trustedHandles)
    ? currentSettings.trustedHandles
    : [];
  const next = Array.from(new Set([...existing, normalized])).sort();
  currentSettings.trustedHandles = next;
  chrome.storage.local.set({ trustedHandles: next });
  input.value = "";
  renderTrustedHandles(next);
}


function renderChangelog() {
  const body = el("changelogBody");
  if (!body) return;
  body.textContent = "";
  const entries = Array.isArray(CHANGELOG) ? CHANGELOG : [];
  for (const entry of entries) {
    const block = document.createElement("div");
    block.className = "flex flex-col gap-1.5 pb-3 border-b border-base-300 last:border-b-0 last:pb-0";

    const hdr = document.createElement("div");
    hdr.className = "flex items-center justify-between gap-2";

    const ver = document.createElement("span");
    ver.className = "font-mono font-semibold text-base-content";
    ver.textContent = `v${entry.version}`;
    hdr.appendChild(ver);

    if (entry.date) {
      const dt = document.createElement("span");
      dt.className = "text-[11px] text-base-content/50 font-mono";
      dt.textContent = entry.date;
      hdr.appendChild(dt);
    }
    block.appendChild(hdr);

    const ul = document.createElement("ul");
    ul.className = "list-disc pl-4 flex flex-col gap-1 text-base-content/75 leading-relaxed";
    for (const item of entry.changes || []) {
      const li = document.createElement("li");
      li.textContent = item;
      ul.appendChild(li);
    }
    block.appendChild(ul);
    body.appendChild(block);
  }
}

function renderUpdateState(update) {
  const banner = el("updateBanner");
  const bannerText = el("updateBannerText");
  const dot = el("updateDot");
  const statusBadge = el("updateStatusBadge");
  const currentVerEl = el("updateCurrentVer");
  const latestVerEl = el("updateLatestVer");
  const summaryEl = el("updateSummaryText");
  const notesEl = el("updateNotesList");
  const checkedEl = el("updateCheckedAt");
  const releaseLink = el("openReleaseLink");

  const manifest = chrome.runtime.getManifest && chrome.runtime.getManifest();
  const curVer = (update && update.currentVersion) || (manifest && manifest.version) || "1.0.0";
  if (currentVerEl) currentVerEl.textContent = `v${curVer}`;

  if (!update) return;

  const isAvail = update.status === "update_available";
  const isUpToDate = update.status === "up_to_date";

  if (banner) banner.classList.toggle("hidden", !isAvail);
  if (dot) dot.classList.toggle("hidden", !isAvail);
  if (bannerText && isAvail) {
    bannerText.textContent = `Update v${update.latestVersion} is available.`;
  }

  if (statusBadge) {
    if (isAvail) {
      statusBadge.className = "badge badge-xs badge-info";
      statusBadge.textContent = "Update available";
    } else if (isUpToDate) {
      statusBadge.className = "badge badge-xs badge-success badge-soft";
      statusBadge.textContent = "Up to date";
    } else {
      statusBadge.className = "badge badge-xs badge-ghost";
      statusBadge.textContent = "Offline / N/A";
    }
  }

  if (latestVerEl) {
    latestVerEl.textContent = update.latestVersion ? `v${update.latestVersion}` : "—";
  }

  if (summaryEl) {
    if (isAvail) {
      summaryEl.textContent = `A newer version (v${update.latestVersion}) is ready to download.`;
    } else if (isUpToDate) {
      summaryEl.textContent = "You're running the latest version of danganguard.";
    } else {
      summaryEl.textContent = "Couldn't reach the update server right now. You can try again later.";
    }
  }

  if (notesEl) {
    notesEl.textContent = "";
    const notes = Array.isArray(update.notes) ? update.notes : [];
    if (isAvail && notes.length > 0) {
      for (const n of notes) {
        const li = document.createElement("li");
        li.textContent = n;
        notesEl.appendChild(li);
      }
      notesEl.classList.remove("hidden");
    } else {
      notesEl.classList.add("hidden");
    }
  }

  if (releaseLink) {
    if (isAvail && update.releaseUrl) {
      releaseLink.href = update.releaseUrl;
      releaseLink.classList.remove("hidden");
    } else {
      releaseLink.classList.add("hidden");
    }
  }

  if (checkedEl && update.checkedAt) {
    try {
      checkedEl.textContent = `Last checked: ${new Date(update.checkedAt).toLocaleString()}`;
    } catch (_) {
      checkedEl.textContent = "";
    }
  }
}

function checkUpdates(force = false) {
  const statusBadge = el("updateStatusBadge");
  if (force && statusBadge) {
    statusBadge.className = "badge badge-xs badge-ghost";
    statusBadge.textContent = "Checking…";
  }
  chrome.runtime.sendMessage({ type: "CHECK_UPDATE", force }, (resp) => {
    void chrome.runtime.lastError;
    if (resp && resp.ok && resp.update) {
      renderUpdateState(resp.update);
    }
  });
}

function maybeShowOneTimeDonateModal() {
  chrome.storage.local.get(
    { dr2g_blocked_stats: { totalBlocked: 0 }, dr2g_donate_prompt_dismissed: false },
    (stored) => {
      if (stored.dr2g_donate_prompt_dismissed) return;
      const total =
        stored.dr2g_blocked_stats && Number.isFinite(stored.dr2g_blocked_stats.totalBlocked)
          ? stored.dr2g_blocked_stats.totalBlocked
          : 0;
      const threshold = Number.isFinite(DONATE_PROMPT_THRESHOLD) ? DONATE_PROMPT_THRESHOLD : 5;
      if (total < threshold) return;

      const modal = el("donateModal");
      const textEl = el("donateModalText");
      if (textEl) {
        textEl.textContent = `danganguard has shielded you from ${total} spoilers so far — 100% locally and for free. If it's been helpful, consider buying me a coffee!`;
      }
      if (modal && typeof modal.showModal === "function" && !modal.open) {
        modal.showModal();
      }
    }
  );
}

function dismissDonatePromptPermanently() {
  chrome.storage.local.set({ dr2g_donate_prompt_dismissed: true });
}

function applySettingsToUi(s) {
  currentSettings = { ...DEFAULT_SETTINGS, ...s };
  for (const id of TOGGLE_IDS) {
    const input = el(id);
    if (input) input.checked = !!currentSettings[id];
  }
  el("badgeVerbosity").value =
    currentSettings.badgeVerbosity === "detailed" ? "detailed" : "simple";
  syncThresholdUI();
  syncModelPickerUI();
  renderTrustedHandles(currentSettings.trustedHandles);
  renderCustomKeywords(currentSettings.customKeywords);
}

function loadSettings() {
  chrome.storage.local.get(DEFAULT_SETTINGS, (s) => {
    const { settings, migrated } = migrateSettings(s);
    if (migrated) {
      chrome.storage.local.set({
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
    applySettingsToUi(settings);
  });
}

function bindToggle(id) {
  const input = el(id);
  if (!input) return;
  input.addEventListener("change", () => {
    currentSettings[id] = input.checked;
    chrome.storage.local.set({ [id]: input.checked });
    if (id === "showPresetThresholds") {
      syncThresholdUI();
    }
  });
}

function refreshEngineStatus({ force = false, forceReinit = false } = {}) {
  const modeEl = el("engineMode");
  if (modeEl && forceReinit) {
    modeEl.textContent = "Loading…";
  }

  chrome.runtime.sendMessage(
    { type: "GET_ENGINE_STATUS", force, forceReinit },
    (resp) => {
      const modelEl = el("engineModel");
      const bannerEl = el("offlineBanner");
      const offlineTextEl = el("offlineText");
      const statsEl = el("stats");

      if (chrome.runtime.lastError || !resp || !resp.ok || !resp.engine) {
        renderDownloadProgress(null);
        modeEl.textContent = "Offline";
        modelEl.textContent = "None";
        bannerEl.classList.remove("hidden");
        if (offlineTextEl) {
          offlineTextEl.textContent =
            "Screening is unavailable. Check Engine status under Advanced.";
        }
        statsEl.textContent =
          "Screening is unavailable.\nCheck your connection or retry loading the model.";
        return;
      }

      const engine = resp.engine;
      renderDownloadProgress(engine.downloadProgress);
      currentModelId = engine.activeModel || "danganguard";
      syncThresholdUI();

      if (engine.status === ENGINE_STATUS.DOWNLOADING) {
        modeEl.textContent = "Loading…";
        modelEl.textContent = currentModelId;
        bannerEl.classList.add("hidden");
        statsEl.textContent = `Preparing ${currentModelId}…`;
        return;
      }

      if (engine.status === ENGINE_STATUS.LOCAL_SERVER) {
        const serverModelId =
          (engine.health && engine.health.tier) || engine.activeModel || currentModelId;
        modeEl.textContent = `Local · ${serverModelId}`;
        modelEl.textContent = getModelSpec(serverModelId).label || serverModelId;
        bannerEl.classList.add("hidden");
        const d = engine.health;
        if (d) {
          const st = d.stats || {};
          const frameLine =
            (st.frames ?? 0) > 0
              ? `\nFrames checked: ${st.frames}  Average: ${st.avg_frame_ms ?? 0} ms/frame`
              : "";
          statsEl.textContent =
            `Model: ${getModelSpec(serverModelId).label || serverModelId}\n` +
            `Device: ${d.device || "unknown"}\n` +
            `Checkpoint: ${d.checkpoint}\n` +
            `Images checked: ${st.images ?? 0}  From cache: ${st.cached ?? 0}\n` +
            `Hidden: ${st.blocked ?? 0}  Errors: ${st.errors ?? 0}` +
            frameLine;
        } else {
          statsEl.textContent = "Connected to the local server.";
        }
        return;
      }

      if (engine.status === ENGINE_STATUS.BROWSER_MODE) {
        const runtime = engine.browserRuntime || "wasm";
        const runtimeLabel = runtime === "webgpu" ? "GPU" : runtime === "wasm" ? "CPU" : runtime;
        const activeModelId = engine.activeModel || currentModelId;
        modeEl.textContent = `${runtimeLabel} · ${activeModelId}`;
        bannerEl.classList.add("hidden");
        const st = engine.browserStats || {};
        const probeTxt = engine.probeMs != null ? `${Math.round(engine.probeMs)} ms` : "unknown";
        const frameLine =
          (st.frames ?? 0) > 0
            ? `\nFrames checked: ${st.frames}  Average: ${st.avg_frame_ms ?? 0} ms/frame`
            : "";
        const activeLabel = getModelSpec(activeModelId).label || activeModelId;
        modelEl.textContent = activeLabel;
        statsEl.textContent =
          `Model: ${activeLabel}  Runtime: ${runtime}\n` +
          `Cross-origin isolated: ${String(!!engine.crossOriginIsolated)}  WASM threads: ${engine.wasmThreads ?? 1}\n` +
          `Startup probe: ${probeTxt}\n` +
          `Images checked: ${st.images ?? 0}  From cache: ${st.cached ?? 0}\n` +
          `Hidden: ${st.blocked ?? 0}  Errors: ${st.errors ?? 0}` +
          frameLine;
        return;
      }

      modeEl.textContent = "Offline";
      modelEl.textContent = "None";
      bannerEl.classList.remove("hidden");
      const isLocalOnly = engine.enginePreference === "local";
      if (offlineTextEl) {
        offlineTextEl.textContent = isLocalOnly
          ? "Local server at 127.0.0.1:8765 is not reachable."
          : "Browser model failed to load. Check your connection or Engine status under Advanced.";
      }
      statsEl.textContent =
        `Screening is unavailable.\n` +
        `${engine.error || (isLocalOnly ? "Start the local server at 127.0.0.1:8765." : "Could not load browser model.")}`;
    }
  );
}

const manifest = chrome.runtime.getManifest && chrome.runtime.getManifest();
if (manifest && manifest.version) {
  if (el("extVersion")) el("extVersion").textContent = `v${manifest.version}`;
  if (el("changelogVersionBadge")) el("changelogVersionBadge").textContent = `v${manifest.version}`;
  if (el("updateCurrentVer")) el("updateCurrentVer").textContent = `v${manifest.version}`;
}
if (GITHUB_RELEASES_URL) {
  if (el("openReleaseLink")) el("openReleaseLink").href = GITHUB_RELEASES_URL;
  if (el("changelogReleasesLink")) el("changelogReleasesLink").href = GITHUB_RELEASES_URL;
}
if (DONATE_URL) {
  if (el("donateLink")) el("donateLink").href = DONATE_URL;
  if (el("donateModalCta")) el("donateModalCta").href = DONATE_URL;
}

renderDr2PresetPreview();
renderChangelog();
loadSettings();
for (const id of TOGGLE_IDS) {
  bindToggle(id);
}

el("badgeVerbosity").addEventListener("change", () => {
  const value = el("badgeVerbosity").value === "detailed" ? "detailed" : "simple";
  currentSettings.badgeVerbosity = value;
  chrome.storage.local.set({ badgeVerbosity: value });
});

el("modelSelect").addEventListener("change", () => {
  const pref = el("modelSelect").value;
  if (!["auto", "danganguard", "danganguard-cpu"].includes(pref)) return;
  currentSettings.browserModelPreference = pref;
  syncModelPickerUI();
  chrome.storage.local.set({ browserModelPreference: pref }, () => {
    refreshEngineStatus({ force: false, forceReinit: false });
  });
});

el("localServerSelect").addEventListener("change", () => {
  const pref = el("localServerSelect").value;
  if (!["browser", "auto", "local"].includes(pref)) return;
  currentSettings.enginePreference = pref;
  syncModelPickerUI();
  chrome.storage.local.set({ enginePreference: pref }, () => {
    refreshEngineStatus({ force: true, forceReinit: false });
  });
});

el("retryEngineBtn").addEventListener("click", () => {
  refreshEngineStatus({ force: true, forceReinit: true });
});

el("resetAdvanced").addEventListener("click", () => {
  const defaults = DEFAULT_SETTINGS;
  const modelThresholds = { ...defaults.modelThresholds };
  const modelPresets = { ...defaults.modelPresets };
  const patch = {
    enginePreference: defaults.enginePreference,
    showPresetThresholds: defaults.showPresetThresholds,
    showBadges: defaults.showBadges,
    badgeVerbosity: defaults.badgeVerbosity,
    includeVideoThumbs: defaults.includeVideoThumbs,
    includeCardImages: defaults.includeCardImages,
    threshold: defaults.threshold,
    preset: defaults.preset,
    modelThresholds,
    modelPresets,
  };
  Object.assign(currentSettings, patch);
  for (const id of ["showPresetThresholds", "showBadges", "includeVideoThumbs", "includeCardImages"]) {
    el(id).checked = !!defaults[id];
  }
  el("badgeVerbosity").value =
    defaults.badgeVerbosity === "detailed" ? "detailed" : "simple";
  syncModelPickerUI();
  syncThresholdUI();
  chrome.storage.local.set(patch, () => {
    refreshEngineStatus({ force: false, forceReinit: false });
  });
});

function applyCustomThreshold(v) {
  const nextThresholds = {
    ...DEFAULT_SETTINGS.modelThresholds,
    ...(currentSettings.modelThresholds || {}),
    [currentModelId]: v,
  };
  const nextPresets = {
    ...DEFAULT_SETTINGS.modelPresets,
    ...(currentSettings.modelPresets || {}),
    [currentModelId]: "custom",
  };
  const patch = { modelThresholds: nextThresholds, modelPresets: nextPresets };
  if (currentModelId === "danganguard") {
    patch.threshold = v;
    patch.preset = "custom";
    currentSettings.threshold = v;
    currentSettings.preset = "custom";
  }
  currentSettings.modelThresholds = nextThresholds;
  currentSettings.modelPresets = nextPresets;
  renderPresets(currentModelId, "custom", v);
  chrome.storage.local.set(patch);
}

el("threshold").addEventListener("input", () => {
  if (el("threshold").value.trim() === "") return;
  const v = Number(el("threshold").value);
  if (!Number.isFinite(v) || v < 0 || v > 1) return;
  applyCustomThreshold(v);
});

el("threshold").addEventListener("change", () => {
  let v = Number(el("threshold").value);
  if (!Number.isFinite(v)) {
    v = getEffectiveThreshold(currentSettings, currentModelId);
  }
  v = Math.min(1, Math.max(0, v));
  applyCustomThreshold(v);
  el("threshold").value = String(v);
});

el("addHandleBtn").addEventListener("click", addTrustedHandle);
el("handleInput").addEventListener("keydown", (ev) => {
  if (ev.key === "Enter") {
    ev.preventDefault();
    addTrustedHandle();
  }
});

el("addKeywordBtn").addEventListener("click", addCustomKeywords);
el("keywordInput").addEventListener("keydown", (ev) => {
  if (ev.key === "Enter") {
    ev.preventDefault();
    addCustomKeywords();
  }
});

// Update, Changelog, and One-Time Donate modals
el("openUpdateBtn").addEventListener("click", () => {
  const modal = el("updateModal");
  if (modal && typeof modal.showModal === "function") modal.showModal();
  checkUpdates(false);
});
el("updateBannerBtn").addEventListener("click", () => {
  const modal = el("updateModal");
  if (modal && typeof modal.showModal === "function") modal.showModal();
});
el("checkUpdateNowBtn").addEventListener("click", () => {
  checkUpdates(true);
});

const openChangelog = () => {
  const modal = el("changelogModal");
  if (modal && typeof modal.showModal === "function") modal.showModal();
};
el("openChangelogBtn").addEventListener("click", openChangelog);
el("extVersion").addEventListener("click", openChangelog);

const donateModal = el("donateModal");
if (donateModal) {
  donateModal.addEventListener("close", dismissDonatePromptPermanently);
}
el("donateLaterBtn").addEventListener("click", () => {
  dismissDonatePromptPermanently();
  if (donateModal && donateModal.open) donateModal.close();
});
el("donateModalCta").addEventListener("click", () => {
  dismissDonatePromptPermanently();
  if (donateModal && donateModal.open) donateModal.close();
});

function resetClearReportsConfirm() {
  clearConfirmArmed = false;
  if (clearConfirmTimer) {
    clearTimeout(clearConfirmTimer);
    clearConfirmTimer = null;
  }
  const clearBtn = el("clearReports");
  if (clearBtn) clearBtn.textContent = "Clear reports";
}

function refreshReportsUi() {
  chrome.storage.local.get({ dr2g_reports: [] }, (stored) => {
    const reports = Array.isArray(stored.dr2g_reports) ? stored.dr2g_reports : [];
    const n = reports.length;
    const exportBtn = el("exportReports");
    const clearBtn = el("clearReports");
    if (exportBtn) {
      exportBtn.textContent = `Export reports (${n})`;
      exportBtn.disabled = n === 0;
    }
    if (clearBtn) {
      clearBtn.disabled = n === 0;
      if (n === 0) resetClearReportsConfirm();
    }
  });
}

el("exportReports").addEventListener("click", () => {
  chrome.storage.local.get({ dr2g_reports: [] }, (stored) => {
    const reports = Array.isArray(stored.dr2g_reports) ? stored.dr2g_reports : [];
    if (reports.length === 0) return;
    const jsonl = `${reports.map((r) => JSON.stringify(r)).join("\n")}\n`;
    const blob = new Blob([jsonl], { type: "application/x-ndjson" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "danganguard_reports.jsonl";
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  });
});

el("clearReports").addEventListener("click", () => {
  if (!clearConfirmArmed) {
    clearConfirmArmed = true;
    el("clearReports").textContent = "Click again to clear";
    clearConfirmTimer = setTimeout(resetClearReportsConfirm, 3000);
    return;
  }
  resetClearReportsConfirm();
  chrome.storage.local.set({ dr2g_reports: [] }, () => {
    refreshReportsUi();
  });
});

chrome.runtime.onMessage.addListener((msg) => {
  if (msg && msg.type === "OFFSCREEN_PROGRESS" && msg.progress) {
    renderDownloadProgress(msg.progress);
  }
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== "local") return;
  if (changes.dr2g_reports) {
    refreshReportsUi();
  }
  if (changes.dr2g_update_state && changes.dr2g_update_state.newValue) {
    renderUpdateState(changes.dr2g_update_state.newValue);
  }
  let updated = false;
  for (const [k, v] of Object.entries(changes)) {
    if (
      k === "dr2g_reports" ||
      k === "dr2g_update_state" ||
      k === "dr2g_blocked_stats" ||
      k === "dr2g_donate_prompt_dismissed"
    ) {
      continue;
    }
    currentSettings[k] = v.newValue;
    updated = true;
  }
  if (updated) {
    applySettingsToUi(currentSettings);
  }
});

refreshReportsUi();
refreshEngineStatus({ force: true, forceReinit: false });
checkUpdates(false);
maybeShowOneTimeDonateModal();
