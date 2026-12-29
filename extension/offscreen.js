(() => {
  const DG = globalThis.DG_CONFIG;
  const ort = globalThis.ort;

  if (ort && ort.env) {
    ort.env.logLevel = "error";
    if (ort.env.wasm) {
      ort.env.wasm.wasmPaths = chrome.runtime.getURL("vendor/ort/");
      ort.env.wasm.numThreads = self.crossOriginIsolated
        ? Math.min(6, navigator.hardwareConcurrency || 2)
        : 1;
      ort.env.wasm.proxy = false;
    }
  }

  // Chromium on Windows ignores `powerPreference` and logs a warning (crbug.com/369219127).
  // ONNX Runtime Web's Dawn/Emscripten layer passes it unconditionally; strip it on Windows.
  if (
    typeof navigator !== "undefined" &&
    navigator.gpu &&
    typeof navigator.gpu.requestAdapter === "function" &&
    ((navigator.userAgentData && navigator.userAgentData.platform === "Windows") ||
      /\bWindows\b/i.test(navigator.userAgent || ""))
  ) {
    const gpu = navigator.gpu;
    const origRequestAdapter = gpu.requestAdapter.bind(gpu);
    const wrappedRequestAdapter = function requestAdapter(options) {
      if (options && typeof options === "object" && "powerPreference" in options) {
        const rest = { ...options };
        delete rest.powerPreference;
        return Object.keys(rest).length > 0
          ? origRequestAdapter(rest)
          : origRequestAdapter();
      }
      return arguments.length > 0 ? origRequestAdapter(options) : origRequestAdapter();
    };
    try {
      Object.defineProperty(gpu, "requestAdapter", {
        value: wrappedRequestAdapter,
        configurable: true,
        writable: true,
      });
    } catch (_) {
      // Non-fatal if GPU object cannot be patched.
    }
  }

  const MAX_CACHE_ENTRIES = 1500;
  const PERSISTENT_CACHE_LIMIT = 2000;
  const SCORE_DB_NAME = "danganguard-score-cache";
  const SCORE_DB_VERSION = 1;
  const scoreCache = new Map();
  let scoreDbPromise = null;
  let pendingScoreWrites = new Map();
  let flushScoreTimer = null;

  function openScoreDb() {
    if (scoreDbPromise) return scoreDbPromise;
    scoreDbPromise = new Promise((resolve, reject) => {
      if (typeof indexedDB === "undefined") {
        reject(new Error("IndexedDB unavailable"));
        return;
      }
      const req = indexedDB.open(SCORE_DB_NAME, SCORE_DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains("meta")) {
          db.createObjectStore("meta", { keyPath: "modelId" });
        }
        if (!db.objectStoreNames.contains("scores")) {
          const store = db.createObjectStore("scores", { keyPath: "key" });
          store.createIndex("by_model", "modelId", { unique: false });
          store.createIndex("by_ts", "ts", { unique: false });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error || new Error("IndexedDB open failed"));
    }).catch(() => null);
    return scoreDbPromise;
  }

  async function syncPersistentCacheForModel(spec) {
    if (!spec || !spec.id) return;
    const db = await openScoreDb();
    if (!db) return;
    try {
      const meta = await new Promise((resolve) => {
        const tx = db.transaction("meta", "readonly");
        const req = tx.objectStore("meta").get(spec.id);
        req.onsuccess = () => resolve(req.result || null);
        req.onerror = () => resolve(null);
      });

      const expectedSha = String(spec.sha256 || "");
      if (!meta || meta.sha256 !== expectedSha) {
        // Model changed or first run — invalidate cached scores for this model tier.
        await new Promise((resolve) => {
          const tx = db.transaction(["scores", "meta"], "readwrite");
          const scoresStore = tx.objectStore("scores");
          const idx = scoresStore.index("by_model");
          const cursorReq = idx.openCursor(IDBKeyRange.only(spec.id));
          cursorReq.onsuccess = () => {
            const cursor = cursorReq.result;
            if (cursor) {
              cursor.delete();
              cursor.continue();
            }
          };
          tx.objectStore("meta").put({ modelId: spec.id, sha256: expectedSha, updatedAt: Date.now() });
          tx.oncomplete = () => resolve();
          tx.onerror = () => resolve();
        });
        return;
      }

      const rows = await new Promise((resolve) => {
        const tx = db.transaction("scores", "readonly");
        const idx = tx.objectStore("scores").index("by_model");
        const req = idx.getAll(IDBKeyRange.only(spec.id));
        req.onsuccess = () => resolve(Array.isArray(req.result) ? req.result : []);
        req.onerror = () => resolve([]);
      });
      rows.sort((a, b) => (a.ts || 0) - (b.ts || 0));
      const slice = rows.length > MAX_CACHE_ENTRIES ? rows.slice(rows.length - MAX_CACHE_ENTRIES) : rows;
      for (const row of slice) {
        if (row && typeof row.key === "string" && typeof row.score === "number") {
          scoreCache.set(row.key, row.score);
        }
      }
    } catch (_) {
      // Non-fatal: continue with in-memory cache only.
    }
  }

  function scheduleScorePersistFlush() {
    if (flushScoreTimer) return;
    flushScoreTimer = setTimeout(async () => {
      flushScoreTimer = null;
      if (pendingScoreWrites.size === 0) return;
      const entries = Array.from(pendingScoreWrites.values());
      pendingScoreWrites.clear();
      const db = await openScoreDb();
      if (!db) return;
      try {
        await new Promise((resolve) => {
          const tx = db.transaction("scores", "readwrite");
          const store = tx.objectStore("scores");
          for (const entry of entries) {
            store.put(entry);
          }
          tx.oncomplete = () => resolve();
          tx.onerror = () => resolve();
        });
        const modelIds = new Set(entries.map((e) => e.modelId));
        for (const modelId of modelIds) {
          await new Promise((resolve) => {
            const tx = db.transaction("scores", "readwrite");
            const store = tx.objectStore("scores");
            const idx = store.index("by_model");
            const countReq = idx.count(IDBKeyRange.only(modelId));
            countReq.onsuccess = () => {
              if ((countReq.result || 0) <= PERSISTENT_CACHE_LIMIT) return;
              const req = idx.getAll(IDBKeyRange.only(modelId));
              req.onsuccess = () => {
                const all = Array.isArray(req.result) ? req.result : [];
                if (all.length > PERSISTENT_CACHE_LIMIT) {
                  all.sort((a, b) => (a.ts || 0) - (b.ts || 0));
                  const dropCount = all.length - PERSISTENT_CACHE_LIMIT;
                  for (let i = 0; i < dropCount; i++) {
                    store.delete(all[i].key);
                  }
                }
              };
            };
            tx.oncomplete = () => resolve();
            tx.onerror = () => resolve();
          });
        }
      } catch (_) {
        // Non-fatal persistence failure.
      }
    }, 400);
  }

  let activeSession = null;
  let activeModelId = null;
  let activeRuntime = null;
  let probeMs = null;
  let initError = null;
  let lastPreference = null;
  let ortWasmAborted = false;
  let lastAttemptWasStaleAbort = false;

  let downloadProgress = {
    phase: "idle",
    modelId: null,
    receivedBytes: 0,
    totalBytes: 0,
    percent: 0,
  };
  let lastProgressBroadcastAt = 0;
  let initInFlight = false;
  let downloadStartWaiters = [];

  function resolveDownloadStartWaiters() {
    if (!downloadStartWaiters.length) return;
    const waiters = downloadStartWaiters;
    downloadStartWaiters = [];
    const snap = getStatusSnapshot();
    for (const resolve of waiters) resolve(snap);
  }

  function isActiveDownloadPhase(phase) {
    return phase === "downloading" || phase === "verifying" || phase === "initializing";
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

  const stats = {
    requests: 0,
    images: 0,
    cached: 0,
    blocked: 0,
    errors: 0,
    frames: 0,
    totalFrameMs: 0,
  };

  // Serialize all session init/switch/run operations so ORT never throws "Session already started".
  let opChain = Promise.resolve();
  function enqueueOp(fn) {
    const next = opChain.then(fn, fn);
    opChain = next.catch(() => {});
    return next;
  }

  const canvasPool = new Map();
  const tensorBufPool = new Map();
  function getCanvas(size) {
    let entry = canvasPool.get(size);
    if (!entry) {
      const canvas = new OffscreenCanvas(size, size);
      const ctx = canvas.getContext("2d", { willReadFrequently: true });
      if (!ctx) throw new Error("OffscreenCanvas 2D context unavailable");
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = "high";
      entry = { canvas, ctx };
      canvasPool.set(size, entry);
    }
    return entry;
  }

  function getTensorBuffer(size) {
    let buf = tensorBufPool.get(size);
    if (!buf) {
      buf = new Float32Array(3 * size * size);
      tensorBufPool.set(size, buf);
    }
    return buf;
  }

  function updateProgress(patch, forceBroadcast = false) {
    downloadProgress = { ...downloadProgress, ...patch };
    if (isActiveDownloadPhase(downloadProgress.phase)) {
      resolveDownloadStartWaiters();
    }
    const now = performance.now();
    if (!forceBroadcast && now - lastProgressBroadcastAt < 120) return;
    lastProgressBroadcastAt = now;
    try {
      chrome.runtime.sendMessage(
        { type: "OFFSCREEN_PROGRESS", progress: { ...downloadProgress } },
        () => {
          void chrome.runtime.lastError;
        }
      );
    } catch (_) {
      // Ignore if popup/service worker is not listening.
    }
  }

  function getPublicStats() {
    return {
      requests: stats.requests,
      images: stats.images,
      cached: stats.cached,
      blocked: stats.blocked,
      errors: stats.errors,
      frames: stats.frames,
      avg_frame_ms:
        stats.frames > 0
          ? Number((stats.totalFrameMs / stats.frames).toFixed(1))
          : 0.0,
    };
  }

  function getStatusSnapshot() {
    return {
      ready: !!activeSession,
      activeModel: activeModelId,
      runtime: activeRuntime,
      probeMs,
      crossOriginIsolated: !!self.crossOriginIsolated,
      wasmThreads: ort?.env?.wasm?.numThreads ?? 1,
      error: initError,
      wasmAborted: ortWasmAborted,
      staleAbort: lastAttemptWasStaleAbort,
      downloadProgress: { ...downloadProgress },
      stats: getPublicStats(),
    };
  }

  function cacheGet(key) {
    if (!key || !scoreCache.has(key)) return undefined;
    const val = scoreCache.get(key);
    scoreCache.delete(key);
    scoreCache.set(key, val);
    return val;
  }

  function cacheSet(key, val) {
    if (!key) return;
    if (scoreCache.has(key)) {
      scoreCache.delete(key);
    } else if (scoreCache.size >= MAX_CACHE_ENTRIES) {
      const oldest = scoreCache.keys().next().value;
      if (oldest !== undefined) scoreCache.delete(oldest);
    }
    scoreCache.set(key, val);
    if (activeModelId) {
      pendingScoreWrites.set(key, {
        key,
        modelId: activeModelId,
        score: val,
        ts: Date.now(),
      });
      scheduleScorePersistFlush();
    }
  }

  function resetStats() {
    stats.requests = 0;
    stats.images = 0;
    stats.cached = 0;
    stats.blocked = 0;
    stats.errors = 0;
    stats.frames = 0;
    stats.totalFrameMs = 0;
  }

  async function releaseActiveSession() {
    if (activeSession) {
      try {
        await activeSession.release();
      } catch (_) {
        // Ignore release errors during teardown.
      }
      activeSession = null;
      resetStats();
    }
    activeModelId = null;
    activeRuntime = null;
    probeMs = null;
  }

  async function computeSha256Hex(bytes) {
    const hashBuf = await crypto.subtle.digest("SHA-256", bytes);
    const view = new Uint8Array(hashBuf);
    let hex = "";
    for (let i = 0; i < view.length; i++) {
      hex += view[i].toString(16).padStart(2, "0");
    }
    return hex;
  }

  async function verifyChecksum(bytes, expectedSha256, modelId) {
    if (!expectedSha256) return;
    updateProgress(
      {
        phase: "verifying",
        modelId,
        receivedBytes: bytes.byteLength,
        totalBytes: bytes.byteLength,
        percent: 100,
      },
      true
    );
    const actual = await computeSha256Hex(bytes);
    if (actual.toLowerCase() !== String(expectedSha256).toLowerCase()) {
      throw new Error(
        `Checksum mismatch for ${modelId}: expected ${expectedSha256.slice(0, 12)}, got ${actual.slice(0, 12)}`
      );
    }
  }

  async function readResponseWithProgress(res, modelId, fallbackTotalBytes, abortController = null) {
    const headerLen = Number(res.headers.get("content-length") || 0);
    const totalBytes = headerLen > 0 ? headerLen : fallbackTotalBytes || 0;

    if (!res.body || typeof res.body.getReader !== "function") {
      updateProgress(
        { phase: "downloading", modelId, receivedBytes: 0, totalBytes, percent: 0 },
        true
      );
      const buf = new Uint8Array(await res.arrayBuffer());
      updateProgress(
        {
          phase: "downloading",
          modelId,
          receivedBytes: buf.byteLength,
          totalBytes: totalBytes || buf.byteLength,
          percent: 100,
        },
        true
      );
      return buf;
    }

    const reader = res.body.getReader();
    const chunks = [];
    let receivedBytes = 0;
    updateProgress(
      { phase: "downloading", modelId, receivedBytes: 0, totalBytes, percent: 0 },
      true
    );

    const STALL_TIMEOUT_MS = 20000;
    while (true) {
      let stallTimer = null;
      let readResult;
      try {
        readResult = await Promise.race([
          reader.read(),
          new Promise((_, reject) => {
            stallTimer = setTimeout(() => {
              if (abortController) {
                try {
                  abortController.abort();
                } catch {}
              }
              reject(new Error(`Model download stalled for ${modelId}`));
            }, STALL_TIMEOUT_MS);
          }),
        ]);
      } finally {
        if (stallTimer) clearTimeout(stallTimer);
      }
      const { done, value } = readResult;
      if (done) break;
      if (value && value.byteLength > 0) {
        chunks.push(value);
        receivedBytes += value.byteLength;
        const pct =
          totalBytes > 0 ? Math.min(100, Math.round((receivedBytes / totalBytes) * 100)) : 0;
        updateProgress({
          phase: "downloading",
          modelId,
          receivedBytes,
          totalBytes,
          percent: pct,
        });
      }
    }

    const merged = new Uint8Array(receivedBytes);
    let offset = 0;
    for (let i = 0; i < chunks.length; i++) {
      const chunk = chunks[i];
      merged.set(chunk, offset);
      offset += chunk.byteLength;
      chunks[i] = null;
    }
    chunks.length = 0;
    updateProgress(
      {
        phase: "downloading",
        modelId,
        receivedBytes,
        totalBytes: totalBytes || receivedBytes,
        percent: 100,
      },
      true
    );
    return merged;
  }

  const MODEL_DB_NAME = "danganguard-model-cache";
  const MODEL_DB_VERSION = 1;
  let modelDbPromise = null;

  function openModelDb() {
    if (modelDbPromise) return modelDbPromise;
    modelDbPromise = new Promise((resolve, reject) => {
      if (typeof indexedDB === "undefined") {
        reject(new Error("IndexedDB unavailable"));
        return;
      }
      const req = indexedDB.open(MODEL_DB_NAME, MODEL_DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains("models")) {
          db.createObjectStore("models", { keyPath: "id" });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error || new Error("IndexedDB open failed"));
    }).catch(() => null);
    return modelDbPromise;
  }

  async function readModelFromIdb(spec) {
    const db = await openModelDb();
    if (!db) return null;
    try {
      const row = await new Promise((resolve) => {
        const tx = db.transaction("models", "readonly");
        const req = tx.objectStore("models").get(spec.id);
        req.onsuccess = () => resolve(req.result || null);
        req.onerror = () => resolve(null);
      });
      if (!row || !row.bytes) return null;
      const expectedSha = String(spec.sha256 || "");
      const bytes = new Uint8Array(row.bytes);
      if (expectedSha && row.sha256 !== expectedSha) return null;
      if (spec.sizeBytes && bytes.byteLength !== spec.sizeBytes) return null;
      return bytes;
    } catch (_) {
      return null;
    }
  }

  async function writeModelToIdb(spec, bytes) {
    const db = await openModelDb();
    if (!db) return false;
    try {
      const arrayBuf =
        bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength
          ? bytes.buffer
          : bytes.slice().buffer;
      await new Promise((resolve, reject) => {
        const tx = db.transaction("models", "readwrite");
        tx.objectStore("models").put({
          id: spec.id,
          sha256: String(spec.sha256 || ""),
          bytes: arrayBuf,
          updatedAt: Date.now(),
        });
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error || new Error("IDB write failed"));
      });
      return true;
    } catch (err) {
      console.warn("[danganguard] IndexedDB model cache write failed:", err);
      return false;
    }
  }

  async function loadModelBytes(spec) {
    const onnxFile = spec.onnxFile;
    const cacheKeyUrl = `https://cache.danganguard.local/v1/${onnxFile}?sha256=${encodeURIComponent(spec.sha256 || "")}`;

    // 1. Check Cache Storage (https:// synthetic key; Chromium rejects chrome-extension:// in cache.put)
    if (typeof caches !== "undefined") {
      try {
        const cache = await caches.open(DG.MODEL_CACHE_NAME);
        const cached = await cache.match(cacheKeyUrl);
        if (cached && cached.ok) {
          const bytes = new Uint8Array(await cached.arrayBuffer());
          if (!spec.sizeBytes || bytes.byteLength === spec.sizeBytes) {
            return bytes;
          }
          await cache.delete(cacheKeyUrl);
        }
      } catch (err) {
        console.warn("[danganguard] Cache Storage read failed:", err);
      }
    }

    // 1b. Check IndexedDB fallback cache
    const idbBytes = await readModelFromIdb(spec);
    if (idbBytes) {
      return idbBytes;
    }

    // 2. Check packaged extension asset (local dev override; do not duplicate into cache)
    const localCandidates = [onnxFile];
    if (spec.localOnnxFile && spec.localOnnxFile !== onnxFile) {
      localCandidates.push(spec.localOnnxFile);
    }
    for (const candidate of localCandidates) {
      try {
        const res = await fetch(chrome.runtime.getURL(`models/${candidate}`));
        if (res.ok) {
          return new Uint8Array(await res.arrayBuffer());
        }
      } catch (_) {
        // Continue to next candidate or remote download.
      }
    }

    // 3. Remote download with progress + stall timeout + SHA-256 verification
    const remoteBase = (DG.MODEL_REMOTE_BASE_URL || "").trim().replace(/\/+$/, "");
    if (remoteBase) {
      const controller = new AbortController();
      const headerTimer = setTimeout(() => controller.abort(), 20000);
      let res;
      try {
        res = await fetch(`${remoteBase}/${onnxFile}`, { signal: controller.signal });
      } finally {
        clearTimeout(headerTimer);
      }
      if (!res.ok) {
        const hint =
          res.status === 401 || res.status === 403
            ? " (Hugging Face repo may be private)"
            : "";
        throw new Error(`Failed to download ${onnxFile} (HTTP ${res.status})${hint}`);
      }
      const bytes = await readResponseWithProgress(res, spec.id, spec.sizeBytes, controller);
      await verifyChecksum(bytes, spec.sha256, spec.id);

      let storedInCache = false;
      if (typeof caches !== "undefined") {
        try {
          const cache = await caches.open(DG.MODEL_CACHE_NAME);
          const keys = await cache.keys();
          for (const req of keys) {
            if (req.url.includes(`/v1/${onnxFile}`) && req.url !== cacheKeyUrl) {
              await cache.delete(req);
            }
          }
          const toStore = new Response(bytes, {
            headers: {
              "Content-Type": "application/octet-stream",
              "Content-Length": String(bytes.byteLength),
            },
          });
          await cache.put(cacheKeyUrl, toStore);
          storedInCache = true;
        } catch (err) {
          console.warn("[danganguard] Cache Storage write failed, falling back to IndexedDB:", err);
        }
      }
      if (!storedInCache) {
        await writeModelToIdb(spec, bytes);
      }
      return bytes;
    }

    throw new Error(`Model file not found: ${onnxFile}`);
  }

  async function warmupAndProbe(session, spec) {
    const size = spec.inputSize;
    const dummy = new Float32Array(3 * size * size);
    const inputTensor = new ort.Tensor("float32", dummy, [1, 3, size, size]);
    const feeds = { [spec.inputName]: inputTensor };

    // Warmup run (triggers shader compilation / initial allocations)
    const warmOut = await session.run(feeds);
    for (const t of Object.values(warmOut)) {
      if (t && typeof t.dispose === "function") t.dispose();
    }

    // Timed probe run
    const t0 = performance.now();
    const probeOut = await session.run(feeds);
    const elapsed = performance.now() - t0;
    for (const t of Object.values(probeOut)) {
      if (t && typeof t.dispose === "function") t.dispose();
    }
    if (typeof inputTensor.dispose === "function") inputTensor.dispose();
    return Number(elapsed.toFixed(1));
  }

  async function initWebGpuFast() {
    if (typeof navigator === "undefined" || !navigator.gpu) {
      throw new Error("WebGPU not available in this browser");
    }
    const adapter = await navigator.gpu.requestAdapter();
    if (!adapter) {
      throw new Error("No WebGPU adapter available");
    }
    if (ort && ort.env && ort.env.webgpu && !ort.env.webgpu.adapter) {
      ort.env.webgpu.adapter = adapter;
    }
    const spec = DG.MODELS["danganguard"];
    const bytes = await loadModelBytes(spec);
    updateProgress({ phase: "initializing", modelId: spec.id, percent: 100 }, true);
    const session = await ort.InferenceSession.create(bytes, {
      executionProviders: ["webgpu"],
      logSeverityLevel: 3,
    });
    try {
      const ms = await warmupAndProbe(session, spec);
      return { session, probeMs: ms, modelId: spec.id, runtime: "webgpu" };
    } catch (err) {
      try {
        await session.release();
      } catch (_) {}
      throw err;
    }
  }

  async function initWasmLite() {
    const spec = DG.MODELS["danganguard-cpu"];
    const bytes = await loadModelBytes(spec);
    updateProgress({ phase: "initializing", modelId: spec.id, percent: 100 }, true);
    const session = await ort.InferenceSession.create(bytes, {
      executionProviders: ["wasm"],
      logSeverityLevel: 3,
    });
    try {
      const ms = await warmupAndProbe(session, spec);
      return { session, probeMs: ms, modelId: spec.id, runtime: "wasm" };
    } catch (err) {
      try {
        await session.release();
      } catch (_) {}
      throw err;
    }
  }

  async function fallbackToWasmLite(webgpuErr, contextLabel) {
    console.warn(`[danganguard] ${contextLabel}, falling back to WASM lite:`, webgpuErr);
    try {
      return await initWasmLite();
    } catch (wasmErr) {
      throw new Error(
        `WebGPU init failed (${String(webgpuErr)}); WASM fallback failed (${String(wasmErr)})`
      );
    }
  }

  async function ensureEngineUnlocked(browserModelPreference = "auto", forceReinit = false) {
    const pref = browserModelPreference || "auto";
    if (activeSession && !forceReinit && lastPreference === pref) {
      return getStatusSnapshot();
    }
    if (activeSession && !forceReinit) {
      const alreadySatisfied =
        ((pref === "danganguard" || pref === "danganguard-fast") && activeModelId === "danganguard") ||
        ((pref === "danganguard-cpu" || pref === "danganguard-lite") && activeModelId === "danganguard-cpu") ||
        (pref === "auto" &&
          activeModelId === "danganguard" &&
          typeof probeMs === "number" &&
          probeMs <= DG.WEBGPU_PROBE_MAX_MS);
      if (alreadySatisfied) {
        lastPreference = pref;
        return getStatusSnapshot();
      }
    }

    await releaseActiveSession();
    scoreCache.clear();
    initError = null;
    lastPreference = pref;
    const wasAbortedBefore = ortWasmAborted;
    lastAttemptWasStaleAbort = false;

    initInFlight = true;
    try {
      if (!ort || !ort.InferenceSession) {
        throw new Error("onnxruntime-web (ort) failed to load in offscreen document");
      }

      let chosen = null;
      if (pref === "danganguard-cpu" || pref === "danganguard-lite") {
        chosen = await initWasmLite();
      } else if (pref === "danganguard" || pref === "danganguard-fast") {
        try {
          chosen = await initWebGpuFast();
        } catch (err) {
          chosen = await fallbackToWasmLite(err, "WebGPU init failed");
        }
      } else {
        // "auto": try WebGPU fast; fall back to WASM lite on error or slow probe (> 250ms)
        let fast = null;
        let webgpuErr = null;
        try {
          fast = await initWebGpuFast();
        } catch (err) {
          webgpuErr = err;
        }
        if (fast && fast.probeMs <= DG.WEBGPU_PROBE_MAX_MS) {
          chosen = fast;
        } else {
          if (fast) {
            console.warn(
              `[danganguard] WebGPU probe ${fast.probeMs}ms > ${DG.WEBGPU_PROBE_MAX_MS}ms; falling back to WASM lite`
            );
            try {
              await fast.session.release();
            } catch (_) {}
            try {
              chosen = await initWasmLite();
            } catch (wasmErr) {
              throw new Error(
                `WebGPU probe ${fast.probeMs}ms > ${DG.WEBGPU_PROBE_MAX_MS}ms; WASM fallback failed (${String(wasmErr)})`
              );
            }
          } else {
            chosen = await fallbackToWasmLite(webgpuErr, "WebGPU auto init failed");
          }
        }
      }

      activeSession = chosen.session;
      activeModelId = chosen.modelId;
      activeRuntime = chosen.runtime;
      probeMs = chosen.probeMs;
      initError = null;
      await syncPersistentCacheForModel(DG.getModelSpec(activeModelId));
      updateProgress(
        { phase: "ready", modelId: activeModelId, receivedBytes: 0, totalBytes: 0, percent: 100 },
        true
      );
    } catch (err) {
      const errText = String(err);
      if (errText.includes("initWasm") || errText.includes("initializeWebAssembly")) {
        ortWasmAborted = true;
      }
      if (wasAbortedBefore) {
        lastAttemptWasStaleAbort = true;
      }
      initError = errText;
      activeSession = null;
      activeModelId = null;
      activeRuntime = null;
      probeMs = null;
      updateProgress(
        { phase: "error", modelId: null, receivedBytes: 0, totalBytes: 0, percent: 0 },
        true
      );
    } finally {
      initInFlight = false;
      resolveDownloadStartWaiters();
    }

    return getStatusSnapshot();
  }

  const ALLOWED_IMAGE_DATA_URL_RE = /^data:image\/(jpeg|jpg|png|webp|gif);base64,/i;

  async function fetchImageBitmap(item) {
    if (item.image_b64) {
      const raw = String(item.image_b64).trim();
      const dataUrl = raw.startsWith("data:") ? raw : `data:image/jpeg;base64,${raw}`;
      if (!ALLOWED_IMAGE_DATA_URL_RE.test(dataUrl)) {
        throw new Error("Unsupported image data URL");
      }
      const res = await fetch(dataUrl);
      if (!res.ok) throw new Error(`decode_b64 HTTP ${res.status}`);
      const blob = await res.blob();
      return createImageBitmap(blob);
    }
    if (item.url) {
      const origUrl = String(item.url).trim();
      if (!DG.isAllowedTwimgUrl(origUrl)) {
        throw new Error("Disallowed image URL origin");
      }
      const fastUrl = DG.optimizeTwimgUrl(origUrl);
      const fetchOpts = { credentials: "omit", cache: "force-cache" };
      let res = await fetchWithTimeout(fastUrl, fetchOpts, 12000);
      if (!res.ok && fastUrl !== origUrl) {
        res = await fetchWithTimeout(origUrl, fetchOpts, 12000);
      }
      if (!res.ok) throw new Error(`fetch HTTP ${res.status}`);
      const blob = await res.blob();
      return createImageBitmap(blob);
    }
    throw new Error("Missing url or image_b64");
  }

  function bitmapToTensor(bitmap, spec) {
    const size = spec.inputSize;
    const mean = spec.mean;
    const std = spec.std;
    const scale0 = 1.0 / (255.0 * std[0]);
    const scale1 = 1.0 / (255.0 * std[1]);
    const scale2 = 1.0 / (255.0 * std[2]);
    const bias0 = -mean[0] / std[0];
    const bias1 = -mean[1] / std[1];
    const bias2 = -mean[2] / std[2];

    const { ctx } = getCanvas(size);
    ctx.drawImage(bitmap, 0, 0, size, size);

    const rgba = ctx.getImageData(0, 0, size, size).data;
    const plane = size * size;
    const out = getTensorBuffer(size);
    for (let i = 0; i < plane; i++) {
      const p = i * 4;
      out[i] = rgba[p] * scale0 + bias0;
      out[plane + i] = rgba[p + 1] * scale1 + bias1;
      out[2 * plane + i] = rgba[p + 2] * scale2 + bias2;
    }
    return new ort.Tensor("float32", out, [1, 3, size, size]);
  }

  async function classifyBatchUnlocked(items, threshold, browserModelPreference, modelThresholds) {
    const tBatch = performance.now();
    const status = await ensureEngineUnlocked(browserModelPreference || "auto", false);
    if (!status.ready || !activeSession) {
      throw new Error(status.error || "Browser ONNX engine failed to initialize");
    }

    const spec = DG.getModelSpec(activeModelId);
    const thr =
      typeof threshold === "number" && Number.isFinite(threshold)
        ? threshold
        : DG.getEffectiveThreshold({ modelThresholds }, activeModelId);

    const results = new Array(items.length);
    const toInfer = [];
    let decodeMs = 0;
    let inferMs = 0;
    let nCached = 0;
    let nBlocked = 0;
    let nFrames = 0;

    for (let i = 0; i < items.length; i++) {
      const item = items[i] || {};
      const itemId = String(item.id ?? i);
      const isFrame = !!item.is_frame;
      const url = typeof item.url === "string" ? item.url.trim() : "";
      const mediaKey = String(item.media_key || (url ? url.split("?")[0] : ""));
      const cacheKey = mediaKey ? `${activeModelId}:${mediaKey}` : "";

      if (isFrame) nFrames += 1;

      const hit = cacheGet(cacheKey);
      if (hit !== undefined) {
        const blocked = hit >= thr;
        nCached += 1;
        if (blocked) nBlocked += 1;
        results[i] = {
          id: itemId,
          score: Number(hit.toFixed(4)),
          blocked,
          cached: true,
          cache_type: "media_key",
          is_frame: isFrame,
          ms: 0.0,
        };
      } else {
        toInfer.push({ i, item, itemId, isFrame, cacheKey });
      }
    }

    // Prefetch all uncached image bitmaps concurrently before running B=1 inference.
    if (toInfer.length > 0) {
      const tFetch0 = performance.now();
      const fetched = await Promise.allSettled(
        toInfer.map((entry) => fetchImageBitmap(entry.item))
      );
      decodeMs += performance.now() - tFetch0;

      try {
        for (let k = 0; k < toInfer.length; k++) {
          const { i, itemId, isFrame, cacheKey } = toInfer[k];
          if (k > 0) {
            await new Promise((r) => setTimeout(r, isFrame ? 16 : 8));
          }
          const settled = fetched[k];
          if (settled.status !== "fulfilled") {
            stats.errors += 1;
            results[i] = {
              id: itemId,
              error: String(settled.reason),
              blocked: false,
              score: 0.0,
            };
            continue;
          }

          const bitmap = settled.value;
          try {
            const tPrep = performance.now();
            const inputTensor = bitmapToTensor(bitmap, spec);
            bitmap.close();
            fetched[k] = null;
            decodeMs += performance.now() - tPrep;

            const tInf = performance.now();
            const outMap = await activeSession.run({ [spec.inputName]: inputTensor });
            const outTensor = outMap[spec.outputName];
            const rawScore = Number(outTensor.data[0]);
            const itemMs = performance.now() - tInf;
            inferMs += itemMs;

            if (outTensor && typeof outTensor.dispose === "function") outTensor.dispose();
            if (typeof inputTensor.dispose === "function") inputTensor.dispose();

            // Output is already a [0, 1] Platt-calibrated probability (no sigmoid needed).
            const score = Math.min(1, Math.max(0, Number.isFinite(rawScore) ? rawScore : 0));
            cacheSet(cacheKey, score);
            const blocked = score >= thr;
            if (blocked) nBlocked += 1;

            results[i] = {
              id: itemId,
              score: Number(score.toFixed(4)),
              blocked,
              cached: false,
              is_frame: isFrame,
              ms: Number(itemMs.toFixed(1)),
            };
          } catch (err) {
            if (fetched[k] && fetched[k].status === "fulfilled") {
              try {
                fetched[k].value.close();
              } catch (_) {}
              fetched[k] = null;
            }
            stats.errors += 1;
            results[i] = {
              id: itemId,
              error: String(err),
              blocked: false,
              score: 0.0,
            };
          }
        }
      } finally {
        for (const f of fetched) {
          if (f && f.status === "fulfilled" && f.value) {
            try {
              f.value.close();
            } catch (_) {}
          }
        }
      }
    }

    const batchMs = performance.now() - tBatch;
    stats.requests += 1;
    stats.images += results.length;
    stats.cached += nCached;
    stats.blocked += nBlocked;
    if (nFrames > 0) {
      stats.frames += nFrames;
      stats.totalFrameMs += batchMs;
    }

    return {
      results,
      threshold: thr,
      decode_ms: Number(decodeMs.toFixed(1)),
      gpu_ms: Number(inferMs.toFixed(1)),
      batch_ms: Number(batchMs.toFixed(1)),
      activeModel: activeModelId,
      runtime: activeRuntime,
    };
  }

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (!msg || msg.target !== "offscreen") return false;

    if (msg.type === "OFFSCREEN_STATUS") {
      if (initInFlight && !msg.forceReinit) {
        sendResponse({ ok: true, status: getStatusSnapshot() });
        return false;
      }
      if (msg.init || msg.forceReinit) {
        const initPromise = enqueueOp(() =>
          ensureEngineUnlocked(msg.browserModelPreference || "auto", !!msg.forceReinit)
        );
        const dlStartPromise = new Promise((resolve) => {
          downloadStartWaiters.push(resolve);
        });
        Promise.race([initPromise, dlStartPromise])
          .then((status) => sendResponse({ ok: true, status }))
          .catch((err) => sendResponse({ ok: false, error: String(err) }));
      } else {
        sendResponse({ ok: true, status: getStatusSnapshot() });
      }
      return true;
    }

    if (msg.type === "OFFSCREEN_CLASSIFY_BATCH") {
      enqueueOp(() =>
        classifyBatchUnlocked(
          Array.isArray(msg.items) ? msg.items : [],
          msg.threshold,
          msg.browserModelPreference || "auto",
          msg.modelThresholds || null
        )
      )
        .then((data) => sendResponse({ ok: true, data }))
        .catch((err) => sendResponse({ ok: false, error: String(err) }));
      return true;
    }


    return false;
  });
})();
