(() => {
  const DG = globalThis.DG_CONFIG || {};
  const UI = globalThis.DG_UI || {};
  const {
    setTooltip,
    hideTooltip,
    getActiveTooltipTarget,
    showToast,
    renderDownloadToast,
    reconcileDownloadToastFromEngine,
    isDownloadToastActive,
    onViewportChange,
  } = UI;
  const DEFAULT_SETTINGS = DG.DEFAULT_SETTINGS
    ? { ...DG.DEFAULT_SETTINGS }
    : {
        enabled: true,
        threshold: 0.5903,
        preset: "balanced",
        browserModelPreference: "auto",
        trustedHandles: [],
        showBadges: false,
        useLegacyBadges: false,
        showTrustWhileHidden: false,
        badgeVerbosity: "simple",
        hideWhileScanning: true,
        includeVideoThumbs: true,
        multiFrameVideo: true,
        includeCardImages: true,
        useDr2JpPreset: true,
        filterUsernames: true,
        includeProfileIcons: false,
      };
  const SERVER_OFF_STATUS = (DG.ENGINE_STATUS && DG.ENGINE_STATUS.SERVER_OFF) || "SERVER_OFF";
  const REPORT_STORAGE_KEY = "dr2g_reports";
  const normalizeHandle =
    typeof DG.normalizeHandle === "function"
      ? DG.normalizeHandle
      : (raw) => (typeof raw === "string" ? raw.trim().replace(/^@+/, "").toLowerCase() : "");

  const RESERVED_X_PATHS = new Set([
    "home",
    "explore",
    "notifications",
    "messages",
    "i",
    "search",
    "settings",
    "compose",
    "hashtag",
  ]);

  const VIDEO_FRAME_MAX_DIM = 288;
  const VIDEO_FRAME_QUALITY = 0.72;
  const VIDEO_SEEK_TIMEOUT_MS = 3000;
  const VIDEO_MAX_RETRIES = 1;
  const BLOB_VIDEO_MAX_BYTES = 15 * 1024 * 1024;
  const BLOB_VIDEO_TIMEOUT_MS = 12000;
  const UNCHECKED_STATUSES = new Set([
    "cors",
    "seek_timeout",
    "engine_timeout",
    "not_ready",
    "no_dimensions",
    "no_ctx",
    "server_error",
    "server_off",
  ]);

  function sampleFractionsForDuration(dur) {
    if (Number.isFinite(dur) && dur > 90) {
      return [0.15, 0.38, 0.62, 0.85];
    }
    return [0.2, 0.5, 0.8];
  }

  function uncheckedLabelForStatus(status) {
    if (status === "cors") return "CORS";
    if (status === "seek_timeout" || status === "engine_timeout") return "timed out";
    if (status === "not_ready" || status === "no_dimensions") return "still loading";
    if (status === "server_off") return "offline";
    if (status === "server_error") return "engine error";
    return "error";
  }

  function uncheckedReasonForStatus(status) {
    if (status === "cors") return "video frames can't be read from this site (CORS)";
    if (status === "seek_timeout") return "the video didn't seek in time";
    if (status === "engine_timeout") return "the engine took too long to check frames";
    if (status === "not_ready") return "the video didn't load in time";
    if (status === "no_dimensions") return "the video size wasn't available";
    if (status === "no_ctx") return "canvas is unavailable";
    if (status === "server_off") return "the engine is offline";
    if (status === "server_error") return "the engine returned no frame scores";
    return `frame check failed (${status})`;
  }

  let settings = { ...DEFAULT_SETTINGS };
  let activeModelId = "danganguard";
  let activeBackend = "unknown";
  let trustedHandleSet = new Set();
  let activeKeywordMatchers = {
    keywordRegex: null,
    cjkRegex: null,
    handleSubstrRegex: null,
    handleBoundedRegex: null,
  };
  const keywordTracked = new WeakMap();
  const keywordTrackedEls = new Set();
  const sidebarKeywordTracked = new WeakMap();
  const sidebarKeywordEls = new Set();
  const textBlurRevealedScopes = new WeakSet();
  const sessionCountedSpoilers = new Set();
  const MAX_SESSION_COUNTED_SPOILERS = 2000;
  const SIDEBAR_ITEM_SELECTOR = [
    'div[role="link"][data-href^="/i/trending/"]',
    'div[role="link"][data-href^="/search"]',
    'aside a[href^="/i/trending/"]:not([aria-hidden="true"])',
    '[data-testid="trend"]',
    'aside [data-who-to-follow] div[role="link"][data-href]',
    'div[role="link"][data-href^="/"]:has(button[aria-label^="Follow @"])',
    'div[role="link"][data-href^="/"]:has(button[aria-label^="Following @"])',
    'div[role="link"][data-href^="/"]:has(button[aria-label^="Unfollow @"])',
    '[data-testid="UserCell"]',
    'div[role="listbox"] a[role="option"]',
    'div[role="listitem"] > div[role="link"][data-href*="/status/"]',
  ].join(", ");
  const TWEET_TEXT_SELECTOR = '[data-testid="tweetText"], div[lang], div[dir="auto"].whitespace-pre-wrap';

  function recordSpoilerBlocked(key) {
    if (!key || sessionCountedSpoilers.has(key)) return;
    if (sessionCountedSpoilers.size >= MAX_SESSION_COUNTED_SPOILERS) {
      const oldest = sessionCountedSpoilers.values().next().value;
      if (oldest !== undefined) sessionCountedSpoilers.delete(oldest);
    }
    sessionCountedSpoilers.add(key);
    if (chrome.runtime && chrome.runtime.id) {
      try {
        chrome.runtime.sendMessage({ type: "RECORD_SPOILER_BLOCKED", key }, () => {
          void chrome.runtime.lastError;
        });
      } catch (_) {}
    }
  }

  function hasActiveKeywordMatcher() {
    return !!(activeKeywordMatchers.keywordRegex || activeKeywordMatchers.cjkRegex);
  }

  function hasActiveAnyKeywordMatcher() {
    return !!(
      activeKeywordMatchers.keywordRegex ||
      activeKeywordMatchers.cjkRegex ||
      activeKeywordMatchers.handleSubstrRegex ||
      activeKeywordMatchers.handleBoundedRegex
    );
  }

  function rebuildKeywordMatcher() {
    const list = typeof DG.getActiveKeywords === "function" ? DG.getActiveKeywords(settings) : [];
    activeKeywordMatchers = DG.buildKeywordMatchers(list);
  }

  function matchHandleKeyword(rawHandle) {
    return DG.matchHandleKeyword(rawHandle, activeKeywordMatchers);
  }

  function matchKeywordInText(text) {
    return DG.matchKeywordInText(text, activeKeywordMatchers);
  }

  function getTweetTextNodes(scope, ignoreNestedQuote) {
    if (!scope) return [];
    const nodes = [];
    const candidates = scope.querySelectorAll(TWEET_TEXT_SELECTOR);
    for (const node of candidates) {
      if (node.closest(".dr2g-controls, .dr2g-tweet-controls")) continue;
      if (
        node.matches("div[lang]") &&
        (node.closest('[data-testid="card.wrapper"]') ||
          node.querySelector('img, video, [data-testid="tweetPhoto"]'))
      ) {
        continue;
      }
      if (ignoreNestedQuote) {
        const q = node.closest('div[data-slot="embedded-tweet-frame"], [role="link"][tabindex="0"]');
        if (q && q !== scope && scope.contains(q)) continue;
      }
      // Avoid nesting a child div[lang] inside an already matched tweetText node.
      if (nodes.some((p) => p.contains(node))) continue;
      nodes.push(node);
    }
    return nodes;
  }

  function resolveLiveAnchor(el) {
    if (el instanceof Element && el.isConnected) return el;
    const st = el ? tracked.get(el) : null;
    if (st && st.lastVideoContainer && st.lastVideoContainer.isConnected) {
      return st.lastVideoContainer;
    }
    if (st && st.controls && st.controls.isConnected) {
      return st.controls;
    }
    return null;
  }

  function getMediaTweetScope(el) {
    const anchor = resolveLiveAnchor(el);
    if (!anchor) return { scope: null, ignoreNestedQuote: false };
    const article = anchor.closest('article, [data-testid="tweet"]');
    const quoteFrame = anchor.closest('div[data-slot="embedded-tweet-frame"]');
    if (quoteFrame) return { scope: quoteFrame, ignoreNestedQuote: false };
    const nestedQuote = anchor.closest('[role="link"][tabindex="0"]');
    if (nestedQuote && article && article.contains(nestedQuote) && nestedQuote !== article) {
      return { scope: nestedQuote, ignoreNestedQuote: false };
    }
    return { scope: article, ignoreNestedQuote: true };
  }

  function isElCurrentlySpoilerHidden(el, st) {
    if (!st || !settings.enabled || isTrustedEl(st) || st.error || !st.hasResult || st.revealed) {
      return false;
    }
    if (st.kind === "avatar") return false;
    const thr = getActiveThreshold();
    const effectiveScore = getEffectiveVideoScore(st, thr);
    return effectiveScore >= thr;
  }

  function syncTweetTextBlurForScope(scope, ignoreNestedQuote) {
    if (!scope) return;
    const textNodes = getTweetTextNodes(scope, ignoreNestedQuote);
    if (!textNodes.length) return;

    // Check if any tracked media inside this exact scope is currently spoiler-hidden.
    let hasHiddenMedia = false;
    if (settings.enabled && settings.blurTweetText) {
      const scopedSet = scopeTrackedMedia.get(scope);
      if (scopedSet) {
        for (const trackedEl of scopedSet) {
          const tSt = tracked.get(trackedEl);
          if (!tSt || !isTrackedLive(trackedEl, tSt)) {
            scopedSet.delete(trackedEl);
            continue;
          }
          if (isElCurrentlySpoilerHidden(trackedEl, tSt)) {
            hasHiddenMedia = true;
            break;
          }
        }
      }
    }

    if (!hasHiddenMedia) {
      textBlurRevealedScopes.delete(scope);
    }
    const shouldBlur = hasHiddenMedia && !textBlurRevealedScopes.has(scope);
    for (const node of textNodes) {
      node.classList.toggle("dr2g-text-blur", shouldBlur);
      if (shouldBlur) {
        setTooltip(node, "Spoiler text hidden. Click to show.");
        if (!node.dataset.dr2gTextClickBound) {
          node.dataset.dr2gTextClickBound = "1";
          node.addEventListener(
            "click",
            (ev) => {
              if (!node.classList.contains("dr2g-text-blur")) return;
              ev.preventDefault();
              ev.stopPropagation();
              textBlurRevealedScopes.add(scope);
              for (const n of getTweetTextNodes(scope, ignoreNestedQuote)) {
                n.classList.remove("dr2g-text-blur");
                setTooltip(n, "");
              }
            },
            true
          );
        }
      } else {
        setTooltip(node, "");
      }
    }
  }

  function syncTweetTextBlurForEl(el) {
    const { scope, ignoreNestedQuote } = getMediaTweetScope(el);
    syncTweetTextBlurForScope(scope, ignoreNestedQuote);
  }

  function extractTweetFilterText(article) {
    if (!article) return "";
    const parts = [];
    const textNodes = article.querySelectorAll(`${TWEET_TEXT_SELECTOR}, [data-testid="card.wrapper"]`);
    for (const n of textNodes) {
      if (n.closest(".dr2g-controls, .dr2g-tweet-controls")) continue;
      const txt = (n.textContent || "").trim();
      if (txt) parts.push(txt);
    }
    if (settings.filterUsernames !== false) {
      const authorNodes = article.querySelectorAll('[id$="-author"], [data-testid="User-Name"]');
      for (const n of authorNodes) {
        if (n.closest(".dr2g-controls, .dr2g-tweet-controls")) continue;
        const txt = (n.textContent || "").trim();
        if (txt) parts.push(txt);
      }
      const handle = findHandleInScope(article, true);
      if (handle) parts.push(`@${handle}`);
    }
    const imgs = article.querySelectorAll("img[alt]");
    for (const im of imgs) {
      const alt = (im.getAttribute("alt") || "").trim();
      if (alt && alt !== "Image" && alt !== "Video thumbnail" && alt !== "Card image") {
        parts.push(alt);
      }
    }
    return parts.join(" \n ");
  }

  function isInsideKeywordBlockedTweet(el) {
    if (!(el instanceof Element)) return false;
    if (!settings.enabled || !settings.keywordFilterEnabled) return false;
    if (el.closest(".dr2g-sidebar-keyword-blocked")) return true;
    const article = el.closest('article, [data-testid="tweet"]');
    if (article) {
      const kst = keywordTracked.get(article);
      if (kst && kst.matchedKeyword && !kst.revealed) return true;
    }
    return false;
  }

  function ensureTweetControls(article, kst) {
    if (kst.controls && kst.controls.isConnected) return kst.controls;
    const controls = document.createElement("div");
    controls.className = "dr2g-tweet-controls";

    const badge = document.createElement("button");
    badge.type = "button";
    badge.className = "dr2g-badge dr2g-blocked";
    badge.addEventListener("click", (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      const st = keywordTracked.get(article);
      if (!st) return;
      st.revealed = !st.revealed;
      applyKeywordBlockState(article);
      if (st.revealed && settings.enabled) {
        scanRoot(article);
      }
    });

    const trustBtn = document.createElement("button");
    trustBtn.type = "button";
    trustBtn.className = "dr2g-subbtn dr2g-trust-btn dr2g-hidden";
    trustBtn.addEventListener("click", (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      const st = keywordTracked.get(article);
      if (st && st.handle) trustHandle(st.handle);
    });

    controls.appendChild(badge);
    controls.appendChild(trustBtn);
    article.classList.add("dr2g-tweet-host");
    article.insertBefore(controls, article.firstChild);
    kst.controls = controls;
    kst.badge = badge;
    kst.trustBtn = trustBtn;
    return controls;
  }

  function clearKeywordBlockState(article) {
    const kst = keywordTracked.get(article);
    article.classList.remove("dr2g-tweet-keyword-blocked", "dr2g-tweet-host");
    if (kst && kst.controls && kst.controls.parentElement) {
      kst.controls.remove();
    }
    if (kst) {
      kst.controls = null;
      kst.badge = null;
      kst.trustBtn = null;
      kst.matchedKeyword = "";
      kst.revealed = false;
    }
  }

  const APP_LOGO_URL =
    chrome.runtime && typeof chrome.runtime.getURL === "function"
      ? chrome.runtime.getURL("icons/actionbar_logo.png")
      : "";
  const actionBarSlots = new WeakMap();
  const actionBarArticles = new Set();
  let activeActionBarPopover = null;
  let activeActionBarTrigger = null;
  const activePopoverButtonsByKey = new Map();

  function closeActionBarPopover(restoreFocus = false) {
    if (activeActionBarPopover && activeActionBarPopover.parentElement) {
      activeActionBarPopover.remove();
    }
    activeActionBarPopover = null;
    activePopoverButtonsByKey.clear();
    const trig = activeActionBarTrigger;
    activeActionBarTrigger = null;
    if (restoreFocus && trig && trig.isConnected && typeof trig.focus === "function") {
      trig.focus();
    }
  }

  function syncPopoverButtonsForMediaKey(mediaKey) {
    const btn = activePopoverButtonsByKey.get(mediaKey);
    if (!btn || !btn.isConnected) return;
    const reported = isReportedMedia(mediaKey, "fn");
    btn.textContent = reported ? "Undo" : "Missed spoiler";
    btn.classList.toggle("dr2g-reporting", reported);
  }

  function isInsideNestedQuote(el, article) {
    const q = el.closest('div[data-slot="embedded-tweet-frame"]');
    return !!(q && q !== article && article.contains(q));
  }

  function findActionBarMount(article) {
    if (!(article instanceof Element)) return null;

    const actionSelector =
      '[data-engagement-action="reply"], [data-engagement-action="retweet"], [data-engagement-action="like"], [data-engagement-action="bookmark"], [data-engagement-action="share"], [data-testid="reply"], [data-testid="retweet"], [data-testid="unretweet"], [data-testid="like"], [data-testid="unlike"], [data-testid="bookmark"], [data-testid="removeBookmark"]';

    // Target the bottom engagement action bar [role="group"] (ignoring nested quotes).
    const groups = article.querySelectorAll('[role="group"]');
    let group = null;
    for (const g of groups) {
      if (isInsideNestedQuote(g, article)) continue;
      if (g.querySelector(actionSelector)) {
        group = g;
      }
    }

    // Fallback when X omits [role="group"]: walk up from bookmark/share to the shared action row.
    if (!group) {
      const anchors = article.querySelectorAll(
        '[data-engagement-action="bookmark"], [data-engagement-action="share"], [data-testid="bookmark"], [data-testid="removeBookmark"]'
      );
      for (const a of anchors) {
        if (isInsideNestedQuote(a, article)) continue;
        let cur = a.parentElement;
        while (cur && cur !== article) {
          if (
            cur.querySelector(
              '[data-engagement-action="reply"], [data-engagement-action="retweet"], [data-engagement-action="like"], [data-testid="reply"], [data-testid="retweet"], [data-testid="unretweet"], [data-testid="like"], [data-testid="unlike"]'
            )
          ) {
            group = cur;
            break;
          }
          cur = cur.parentElement;
        }
        if (group) break;
      }
    }
    if (!group) return null;

    // Preferred: first child of the bottom-right [Grok][Bookmark][Share] flex cluster.
    const trailingCluster = group.querySelector(
      ':scope > div:has([data-engagement-action="share"], [data-engagement-action="bookmark"], [data-testid="bookmark"], [data-testid="removeBookmark"])'
    );
    if (trailingCluster && getComputedStyle(trailingCluster).display !== "none") {
      const firstNonOwn = Array.from(trailingCluster.children).find(
        (c) => !c.classList.contains("dr2g-actionbar-slot")
      ) || null;
      return { parent: trailingCluster, before: firstNonOwn };
    }

    // Legacy fallback: insert before Grok, Bookmark, or Share direct child inside group.
    const refCandidate = group.querySelector(
      'button[aria-label*="Grok" i], [data-testid*="grok" i], [data-testid="bookmark"], [data-testid="removeBookmark"], [data-engagement-action="bookmark"], [data-engagement-action="share"]'
    );
    if (refCandidate) {
      let refNode = refCandidate;
      while (refNode.parentElement && refNode.parentElement !== group) {
        refNode = refNode.parentElement;
      }
      if (refNode.parentElement === group && !refNode.classList.contains("dr2g-actionbar-slot")) {
        return { parent: group, before: refNode };
      }
    }
    return { parent: group, before: null };
  }

  function getSafeMediaForArticle(article) {
    if (!(article instanceof Element)) return [];
    const items = [];
    const thr = getActiveThreshold();
    const articleSet = articleTrackedMedia.get(article);
    if (!articleSet) return items;
    for (const el of articleSet) {
      const st = tracked.get(el);
      if (!st || !isTrackedLive(el, st)) {
        articleSet.delete(el);
        continue;
      }
      if (st.kind === "avatar" || !st.hasResult || st.error || isTrustedEl(st)) continue;
      const effectiveScore = getEffectiveVideoScore(st, thr);
      const isUncheckedBlock =
        st.kind === "video_thumb" &&
        settings.multiFrameVideo &&
        st.score < thr &&
        st.frameStats &&
        st.frameStats.count === 0 &&
        UNCHECKED_STATUSES.has(st.frameStats.status);
      if (effectiveScore < thr && !isUncheckedBlock) {
        items.push({ el, st, score: effectiveScore });
      }
    }
    return items;
  }

  function openActionBarPopover(btn, items) {
    closeActionBarPopover();
    const pop = document.createElement("div");
    pop.className = "dr2g-actionbar-popover";
    pop.setAttribute("role", "menu");
    let firstBtn = null;
    items.forEach((item, idx) => {
      const row = document.createElement("div");
      row.className = "dr2g-actionbar-popover-row";
      const label = document.createElement("span");
      label.className = "dr2g-actionbar-popover-label";
      label.textContent = `Media ${idx + 1} (${item.score.toFixed(2)})`;
      const actionBtn = document.createElement("button");
      actionBtn.type = "button";
      const reported = isReportedMedia(item.st.mediaKey, "fn");
      actionBtn.className = reported
        ? "dr2g-subbtn dr2g-report-btn dr2g-reporting"
        : "dr2g-subbtn dr2g-report-btn";
      actionBtn.textContent = reported ? "Undo" : "Missed spoiler";
      actionBtn.addEventListener("click", (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        toggleReport(item.el, "fn");
        syncPopoverButtonsForMediaKey(item.st.mediaKey);
        const article = btn.closest('article, [data-testid="tweet"]');
        if (article) syncActionBarForArticle(article);
      });
      if (item.st.mediaKey) activePopoverButtonsByKey.set(item.st.mediaKey, actionBtn);
      if (!firstBtn) firstBtn = actionBtn;
      row.appendChild(label);
      row.appendChild(actionBtn);
      pop.appendChild(row);
    });
    document.body.appendChild(pop);
    const rect = btn.getBoundingClientRect();
    const popW = pop.offsetWidth;
    const popH = pop.offsetHeight;
    const left = Math.max(8, Math.min(rect.left + rect.width / 2 - popW / 2, window.innerWidth - popW - 8));
    let top = rect.top - popH - 8;
    if (top < 8) {
      top = Math.min(window.innerHeight - popH - 8, rect.bottom + 8);
    }
    pop.style.left = `${Math.round(left)}px`;
    pop.style.top = `${Math.round(top)}px`;
    activeActionBarPopover = pop;
    activeActionBarTrigger = btn;
    if (firstBtn && typeof firstBtn.focus === "function") {
      firstBtn.focus();
    }
  }

  function removeActionBarForArticle(article) {
    const entry = actionBarSlots.get(article);
    if (entry && entry.slot && entry.slot.parentElement) {
      entry.slot.remove();
    }
    actionBarSlots.delete(article);
    actionBarArticles.delete(article);
  }

  function syncActionBarForArticle(article) {
    if (!(article instanceof Element) || !article.isConnected) {
      if (article) removeActionBarForArticle(article);
      return;
    }
    if (!settings.enabled || settings.useLegacyBadges) {
      removeActionBarForArticle(article);
      return;
    }
    const items = getSafeMediaForArticle(article);
    if (!items.length) {
      removeActionBarForArticle(article);
      return;
    }
    const mount = findActionBarMount(article);
    if (!mount || !mount.parent) return;
    let entry = actionBarSlots.get(article);
    const needsMount =
      !entry ||
      !entry.slot ||
      !entry.slot.isConnected ||
      entry.slot.parentElement !== mount.parent ||
      (mount.before && entry.slot.nextElementSibling !== mount.before);
    if (needsMount) {
      if (!entry || !entry.slot) {
        const slot = document.createElement("div");
        slot.className = "dr2g-actionbar-slot";
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "dr2g-actionbar-btn";
        const logo = document.createElement("img");
        logo.className = "dr2g-actionbar-logo";
        logo.src = APP_LOGO_URL;
        logo.alt = "";
        logo.width = 19;
        logo.height = 19;
        logo.draggable = false;
        btn.appendChild(logo);
        btn.addEventListener("click", (ev) => {
          ev.preventDefault();
          ev.stopPropagation();
          const currentItems = getSafeMediaForArticle(article);
          if (!currentItems.length) return;
          if (currentItems.length === 1) {
            toggleReport(currentItems[0].el, "fn");
            syncActionBarForArticle(article);
          } else {
            if (activeActionBarPopover) {
              closeActionBarPopover();
            } else {
              openActionBarPopover(btn, currentItems);
            }
          }
        });
        slot.appendChild(btn);
        entry = { slot, btn };
      }
      if (mount.before && mount.before.parentElement === mount.parent) {
        mount.parent.insertBefore(entry.slot, mount.before);
      } else {
        mount.parent.appendChild(entry.slot);
      }
      actionBarSlots.set(article, entry);
      actionBarArticles.add(article);
    }
    const anyReported = items.some((it) => isReportedMedia(it.st.mediaKey, "fn"));
    entry.btn.classList.toggle("dr2g-reporting", anyReported);
    entry.btn.setAttribute(
      "aria-label",
      anyReported ? "Missed spoiler reported" : "Report missed spoiler"
    );
    setTooltip(
      entry.btn,
      anyReported ? "Missed spoiler reported. Click to undo." : "Report missed spoiler"
    );
  }

  function syncActionBarForEl(el) {
    const anchor = resolveLiveAnchor(el);
    if (!anchor) return;
    const article = anchor.closest('article, [data-testid="tweet"]');
    if (article) syncActionBarForArticle(article);
  }

  function syncAllActionBars() {
    if (!settings.enabled || settings.useLegacyBadges) {
      closeActionBarPopover();
      for (const a of Array.from(actionBarArticles)) removeActionBarForArticle(a);
      return;
    }
    const articles = new Set(actionBarArticles);
    for (const el of trackedEls) {
      const anchor = resolveLiveAnchor(el);
      if (!anchor) continue;
      const a = anchor.closest('article, [data-testid="tweet"]');
      if (a) articles.add(a);
    }
    for (const a of articles) syncActionBarForArticle(a);
  }

  document.addEventListener(
    "click",
    (ev) => {
      const t = ev.target;
      if (t instanceof Element && activeActionBarPopover && !t.closest(".dr2g-actionbar-popover, .dr2g-actionbar-btn")) {
        closeActionBarPopover();
      }
    },
    true
  );
  document.addEventListener(
    "keydown",
    (ev) => {
      if (ev.key === "Escape" && activeActionBarPopover) {
        closeActionBarPopover(true);
      }
    },
    true
  );
  if (typeof onViewportChange === "function") {
    onViewportChange((kind) => {
      closeActionBarPopover();
      if (kind === "resize-settled") syncAllActionBars();
    });
  }

  function applyKeywordBlockState(article) {
    const kst = keywordTracked.get(article);
    if (!kst || !kst.matchedKeyword || !settings.enabled || !settings.keywordFilterEnabled) {
      clearKeywordBlockState(article);
      return;
    }
    if (kst.handle && trustedHandleSet.has(kst.handle)) {
      clearKeywordBlockState(article);
      return;
    }
    ensureTweetControls(article, kst);
    const showDetails = settings.badgeVerbosity === "detailed";
    const kw = kst.matchedKeyword;

    if (!kst.revealed) {
      article.classList.add("dr2g-tweet-keyword-blocked");
      kst.controls.classList.remove("dr2g-tweet-controls-revealed");
      kst.badge.className = "dr2g-badge dr2g-blocked";
      kst.badge.textContent = "Spoiler keyword · Show";
      setTooltip(kst.badge, "Matched a filtered keyword. Click to show.");
      article.querySelectorAll("video").forEach((v) => {
        if (!v.paused) v.pause();
      });
      const tweetKey = kst.tweetUrl || `kw:${kst.handle || "unknown"}:${kw}:${(kst.textSig || "").slice(0, 48)}`;
      recordSpoilerBlocked(`kw:${tweetKey}`);
    } else {
      article.classList.remove("dr2g-tweet-keyword-blocked");
      kst.controls.classList.add("dr2g-tweet-controls-revealed");
      kst.badge.className = "dr2g-badge dr2g-revealed";
      kst.badge.textContent = showDetails ? `Shown (${kw}) · Hide` : "Shown · Hide";
      setTooltip(
        kst.badge,
        showDetails
          ? `Matched keyword "${kw}". Click to hide again.`
          : "Click to hide this post again."
      );
    }

    if (kst.trustBtn) {
      if (kst.handle && (kst.revealed || settings.showTrustWhileHidden)) {
        kst.trustBtn.textContent = `Trust @${kst.handle}`;
        setTooltip(kst.trustBtn, `Don't filter posts from @${kst.handle}.`);
        kst.trustBtn.classList.remove("dr2g-hidden");
      } else {
        kst.trustBtn.classList.add("dr2g-hidden");
      }
    }
  }

  function evaluateTweetKeywords(article) {
    if (!(article instanceof Element)) return false;
    if (!settings.enabled || !settings.keywordFilterEnabled || !hasActiveKeywordMatcher()) {
      if (keywordTracked.has(article)) {
        clearKeywordBlockState(article);
        keywordTracked.delete(article);
        keywordTrackedEls.delete(article);
      }
      return false;
    }
    const handle = findHandleInScope(article, true);
    if (handle && trustedHandleSet.has(handle)) {
      if (keywordTracked.has(article)) {
        clearKeywordBlockState(article);
        keywordTracked.delete(article);
        keywordTrackedEls.delete(article);
      }
      return false;
    }
    const text = extractTweetFilterText(article);
    let matched = matchKeywordInText(text);
    if (!matched && settings.filterUsernames !== false) {
      matched = matchHandleKeyword(handle);
      if (!matched) {
        const quoteScope = article.querySelector('div[data-slot="embedded-tweet-frame"]');
        if (quoteScope) {
          const qHandle = findHandleInScope(quoteScope, false);
          if (qHandle && !trustedHandleSet.has(qHandle)) {
            matched = matchHandleKeyword(qHandle);
          }
        }
      }
    }
    if (!matched) {
      if (keywordTracked.has(article)) {
        clearKeywordBlockState(article);
        keywordTracked.delete(article);
        keywordTrackedEls.delete(article);
      }
      return false;
    }
    let kst = keywordTracked.get(article);
    if (!kst) {
      kst = {
        matchedKeyword: matched,
        handle,
        tweetUrl: findTweetUrlInScope(article, true),
        textSig: text.slice(0, 64),
        revealed: false,
        controls: null,
        badge: null,
        trustBtn: null,
      };
      keywordTracked.set(article, kst);
      keywordTrackedEls.add(article);
    } else {
      kst.matchedKeyword = matched;
      if (!kst.handle && handle) kst.handle = handle;
      if (!kst.tweetUrl) kst.tweetUrl = findTweetUrlInScope(article, true);
    }
    applyKeywordBlockState(article);
    return !kst.revealed;
  }

  function refreshAllKeywordTweets() {
    for (const article of Array.from(keywordTrackedEls)) {
      if (!article.isConnected) {
        keywordTracked.delete(article);
        keywordTrackedEls.delete(article);
        continue;
      }
      const wasBlocked = !!(keywordTracked.get(article) && !keywordTracked.get(article).revealed);
      const nowBlocked = evaluateTweetKeywords(article);
      if (wasBlocked && !nowBlocked && settings.enabled) {
        scanRoot(article);
      }
    }
    for (const item of Array.from(sidebarKeywordEls)) {
      if (!item.isConnected) {
        sidebarKeywordTracked.delete(item);
        sidebarKeywordEls.delete(item);
        continue;
      }
      const sst = sidebarKeywordTracked.get(item);
      if (sst && sst.isProfileHeader) continue;
      evaluateSidebarKeywordItem(item);
    }
    evaluateProfileHeader(document.body);
  }

  function extractSidebarItemText(item) {
    if (!item) return "";
    const parts = [];
    const walker = document.createTreeWalker(item, NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        const parent = node.parentElement;
        if (parent && parent.closest(".dr2g-controls, .dr2g-sidebar-controls, .dr2g-tweet-controls")) {
          return NodeFilter.FILTER_REJECT;
        }
        return NodeFilter.FILTER_ACCEPT;
      },
    });
    let cur = walker.nextNode();
    while (cur) {
      if (cur.nodeValue) parts.push(cur.nodeValue);
      cur = walker.nextNode();
    }
    return parts.join(" ").trim();
  }

  function clearSidebarKeywordState(item) {
    const sst = sidebarKeywordTracked.get(item);
    item.classList.remove("dr2g-sidebar-keyword-blocked", "dr2g-sidebar-host");
    if (sst && sst.controls && sst.controls.parentElement) {
      sst.controls.remove();
    }
    if (sst) {
      sst.controls = null;
      sst.badge = null;
      sst.matchedKeyword = "";
      sst.revealed = false;
    }
  }

  function extractHandleFromItem(item) {
    if (!(item instanceof Element)) return "";
    const dataHref = item.getAttribute("data-href") || item.getAttribute("href") || "";
    const mHref = dataHref.match(/^\/([A-Za-z0-9_]{1,15})(?:\/status\/|$|\?)/);
    if (mHref) {
      const h = normalizeHandle(mHref[1]);
      if (h && !RESERVED_X_PATHS.has(h)) return h;
    }
    const avatarImg = item.querySelector('img[alt^="@"]');
    if (avatarImg) {
      const h = normalizeHandle((avatarImg.getAttribute("alt") || "").trim());
      if (h && !RESERVED_X_PATHS.has(h)) return h;
    }
    const spans = item.querySelectorAll('span[dir="ltr"]');
    for (const sp of spans) {
      const txt = (sp.textContent || "").trim();
      const m = txt.match(/^@([A-Za-z0-9_]{1,15})$/);
      if (m) {
        const h = normalizeHandle(m[1]);
        if (h && !RESERVED_X_PATHS.has(h)) return h;
      }
    }
    return "";
  }

  function isOverlaySidebarItem(item) {
    if (!(item instanceof Element)) return false;
    return item.matches('a[role="option"], div[role="listitem"] > div[role="link"][data-href*="/status/"]');
  }

  function applySidebarKeywordState(item) {
    const sst = sidebarKeywordTracked.get(item);
    if (!sst || !sst.matchedKeyword || !settings.enabled || !settings.keywordFilterEnabled) {
      clearSidebarKeywordState(item);
      return;
    }
    if (!sst.controls || !sst.controls.isConnected) {
      const controls = document.createElement("div");
      controls.className = "dr2g-sidebar-controls";
      const badge = document.createElement("button");
      badge.type = "button";
      badge.className = "dr2g-badge dr2g-blocked";
      // Keep Search autocomplete popover open when toggling Show/Hide.
      for (const evtName of ["mousedown", "pointerdown"]) {
        badge.addEventListener(evtName, (ev) => {
          ev.preventDefault();
          ev.stopPropagation();
        });
      }
      badge.addEventListener("click", (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        const st = sidebarKeywordTracked.get(item);
        if (!st) return;
        st.revealed = !st.revealed;
        applySidebarKeywordState(item);
      });
      controls.appendChild(badge);
      item.classList.add("dr2g-sidebar-host");
      item.insertBefore(controls, item.firstChild);
      sst.controls = controls;
      sst.badge = badge;
    }
    const showDetails = settings.badgeVerbosity === "detailed";
    const kw = sst.matchedKeyword;
    const useOverlayRevealed = isOverlaySidebarItem(item);
    if (!sst.revealed) {
      item.classList.add("dr2g-sidebar-keyword-blocked");
      sst.controls.classList.remove("dr2g-sidebar-controls-revealed", "dr2g-sidebar-controls-overlay-revealed");
      sst.badge.className = "dr2g-badge dr2g-blocked";
      sst.badge.textContent = "Spoiler · Show";
      setTooltip(sst.badge, "Matched a filtered keyword. Click to show.");
      recordSpoilerBlocked(`sidebar:${kw}:${(sst.textSig || "").slice(0, 48)}`);
    } else {
      item.classList.remove("dr2g-sidebar-keyword-blocked");
      sst.controls.classList.toggle("dr2g-sidebar-controls-revealed", !useOverlayRevealed);
      sst.controls.classList.toggle("dr2g-sidebar-controls-overlay-revealed", useOverlayRevealed);
      sst.badge.className = "dr2g-badge dr2g-revealed";
      sst.badge.textContent = showDetails ? `Shown (${kw}) · Hide` : "Shown · Hide";
      setTooltip(
        sst.badge,
        showDetails
          ? `Matched keyword "${kw}". Click to hide again.`
          : "Click to hide again."
      );
    }
  }

  function evaluateSidebarKeywordItem(item) {
    if (!(item instanceof Element)) return false;
    if (item.closest('article, [data-testid="tweet"]')) return false;
    if (!settings.enabled || !settings.keywordFilterEnabled || !hasActiveAnyKeywordMatcher()) {
      if (sidebarKeywordTracked.has(item)) {
        clearSidebarKeywordState(item);
        sidebarKeywordTracked.delete(item);
        sidebarKeywordEls.delete(item);
      }
      return false;
    }
    const dataHref = item.getAttribute("data-href") || "";
    const isMediaTile = /\/status\/\d+/.test(dataHref);
    const isOption = item.matches('a[role="option"]');
    const isUserCard =
      !isMediaTile &&
      ((isOption && !!item.querySelector(".x-avatar")) ||
        item.matches(
          'aside [data-who-to-follow] div[role="link"][data-href], [data-testid="UserCell"], div[role="link"][data-href^="/"]:has(button[aria-label^="Follow @"]), div[role="link"][data-href^="/"]:has(button[aria-label^="Following @"]), div[role="link"][data-href^="/"]:has(button[aria-label^="Unfollow @"])'
        ));
    const handle = extractHandleFromItem(item);
    if (handle && trustedHandleSet.has(handle)) {
      if (sidebarKeywordTracked.has(item)) {
        clearSidebarKeywordState(item);
        sidebarKeywordTracked.delete(item);
        sidebarKeywordEls.delete(item);
      }
      return false;
    }

    const text = extractSidebarItemText(item);
    let matched = "";
    if (isMediaTile) {
      if (settings.filterUsernames !== false && handle) {
        matched = matchHandleKeyword(handle);
      }
    } else if (isUserCard) {
      if (settings.filterUsernames !== false) {
        matched = matchKeywordInText(text);
        if (!matched && handle) {
          matched = matchHandleKeyword(handle);
        }
      }
    } else {
      matched = matchKeywordInText(text);
      if (!matched && isOption && text.trim().startsWith("@") && settings.filterUsernames !== false) {
        matched = matchHandleKeyword(text.trim());
      }
    }

    if (!matched) {
      if (sidebarKeywordTracked.has(item)) {
        clearSidebarKeywordState(item);
        sidebarKeywordTracked.delete(item);
        sidebarKeywordEls.delete(item);
      }
      return false;
    }
    let sst = sidebarKeywordTracked.get(item);
    if (!sst) {
      sst = {
        matchedKeyword: matched,
        textSig: text.slice(0, 64),
        revealed: false,
        controls: null,
        badge: null,
      };
      sidebarKeywordTracked.set(item, sst);
      sidebarKeywordEls.add(item);
    } else {
      sst.matchedKeyword = matched;
    }
    applySidebarKeywordState(item);
    return !sst.revealed;
  }

  function evaluateProfileHeader(root) {
    if (!settings.enabled || !settings.keywordFilterEnabled || settings.filterUsernames === false) {
      for (const el of Array.from(sidebarKeywordEls)) {
        const sst = sidebarKeywordTracked.get(el);
        if (sst && sst.isProfileHeader) {
          clearSidebarKeywordState(el);
          sidebarKeywordTracked.delete(el);
          sidebarKeywordEls.delete(el);
        }
      }
      return;
    }
    if (!root || !(root instanceof Element)) return;
    const h1 = root.matches("main h1") ? root : root.querySelector("main h1");
    if (!h1) return;
    const main = h1.closest("main");
    if (!main) return;
    const hasProfileMedia = !!(
      main.querySelector('a[href$="/header_photo"], a[href$="/photo"]')
    );
    if (!hasProfileMedia) return;
    let headerContainer = h1.parentElement;
    for (let i = 0; i < 6 && headerContainer && headerContainer !== main; i++) {
      if (headerContainer.querySelector('a[href$="/photo"]') || headerContainer.querySelector('a[href$="/header_photo"]')) {
        break;
      }
      headerContainer = headerContainer.parentElement;
    }
    if (!headerContainer || headerContainer === main) return;

    const handle = extractHandleFromItem(headerContainer) || normalizeHandle(location.pathname.split("/")[1] || "");
    if (handle && trustedHandleSet.has(handle)) {
      if (sidebarKeywordTracked.has(headerContainer)) {
        clearSidebarKeywordState(headerContainer);
        sidebarKeywordTracked.delete(headerContainer);
        sidebarKeywordEls.delete(headerContainer);
      }
      return;
    }
    const text = extractSidebarItemText(headerContainer);
    let matched = matchKeywordInText(text);
    if (!matched && handle) {
      matched = matchHandleKeyword(handle);
    }
    if (!matched) {
      if (sidebarKeywordTracked.has(headerContainer)) {
        clearSidebarKeywordState(headerContainer);
        sidebarKeywordTracked.delete(headerContainer);
        sidebarKeywordEls.delete(headerContainer);
      }
      return;
    }
    let sst = sidebarKeywordTracked.get(headerContainer);
    if (!sst) {
      sst = {
        matchedKeyword: matched,
        textSig: text.slice(0, 64),
        revealed: false,
        controls: null,
        badge: null,
        isProfileHeader: true,
      };
      sidebarKeywordTracked.set(headerContainer, sst);
      sidebarKeywordEls.add(headerContainer);
    } else {
      sst.matchedKeyword = matched;
      sst.isProfileHeader = true;
    }
    applySidebarKeywordState(headerContainer);
  }

  // Prevent clicking a blurred Today's News / What's happening item from navigating away.
  for (const evtName of ["click", "pointerdown"]) {
    document.addEventListener(
      evtName,
      (ev) => {
        const t = ev.target;
        if (!(t instanceof Element)) return;
        if (t.closest(".dr2g-sidebar-controls")) return;
        const blocked = t.closest(".dr2g-sidebar-keyword-blocked");
        if (!blocked) return;
        ev.preventDefault();
        ev.stopPropagation();
      },
      true
    );
  }

  function updateActiveBackendFromEngine(engine) {
    if (!engine) return;
    if (engine.status === (DG.ENGINE_STATUS && DG.ENGINE_STATUS.LOCAL_SERVER)) {
      activeBackend = "local";
    } else if (engine.browserRuntime) {
      activeBackend = String(engine.browserRuntime);
    }
  }

  function updateActiveBackendFromResp(resp) {
    if (!resp) return;
    if (resp.engineStatus === (DG.ENGINE_STATUS && DG.ENGINE_STATUS.LOCAL_SERVER)) {
      activeBackend = "local";
    } else if (resp.runtime) {
      activeBackend = String(resp.runtime);
    }
  }

  function getActiveThreshold() {
    if (typeof DG.getEffectiveThreshold === "function") {
      return DG.getEffectiveThreshold(settings, activeModelId);
    }
    return Number(settings.threshold ?? 0.5903);
  }

  function getEffectiveVideoScore(st, thr) {
    return DG.getEffectiveVideoScore(st, thr, settings.multiFrameVideo);
  }

  function syncActiveModel(nextModelId, rescanStale = true) {
    if (!nextModelId || nextModelId === activeModelId) return false;
    activeModelId = nextModelId;
    resultCache.clear();
    frameResultCache.clear();
    frameRetryCounts.clear();
    frameInflightKeys.clear();
    for (const timer of frameAwaitReadyTimers.values()) clearTimeout(timer);
    frameAwaitReadyTimers.clear();
    frameAwaitTimedOutKeys.clear();
    for (const el of trackedEls) {
      const st = tracked.get(el);
      if (!st || !isTrackedLive(el, st)) continue;
      if (st.modelId && st.modelId !== activeModelId) {
        st.score = 0;
        st.hasResult = false;
        st.ms = null;
        st.cached = false;
        st.frameStats = null;
        st.error = null;
        st.serverOff = false;
        st.modelId = null;
        applyVisualState(el);
        if (rescanStale && settings.enabled && !isTrustedEl(st)) {
          enqueueImage(el, st.url, st.mediaKey);
        }
      }
    }
    return true;
  }

  function rebuildTrustedHandleSet() {
    const next = new Set();
    const list = Array.isArray(settings.trustedHandles) ? settings.trustedHandles : [];
    for (const raw of list) {
      const h = normalizeHandle(raw);
      if (h) next.add(h);
    }
    trustedHandleSet = next;
  }

  function isTrustedEl(st) {
    return !!(st && st.handle && trustedHandleSet.has(st.handle));
  }

  function trustHandle(handle) {
    const h = normalizeHandle(handle);
    if (!h) return;
    chrome.storage.local.get({ trustedHandles: [] }, (stored) => {
      const existing = Array.isArray(stored.trustedHandles) ? stored.trustedHandles : [];
      const set = new Set(existing.map((x) => normalizeHandle(x)).filter(Boolean));
      set.add(h);
      const next = Array.from(set).sort();
      chrome.storage.local.set({ trustedHandles: next });
    });
  }

  function findHandleInScope(scope, ignoreNestedQuote) {
    if (!scope) return "";
    const isIgnored = (node) => {
      if (!ignoreNestedQuote) return false;
      const q = node.closest('div[data-slot="embedded-tweet-frame"], [role="link"][tabindex="0"]');
      return !!(q && q !== scope && scope.contains(q));
    };

    // 1. Prefer status permalink a[href*="/status/"]
    const statusLinks = scope.querySelectorAll('a[href*="/status/"]');
    for (const a of statusLinks) {
      if (isIgnored(a)) continue;
      const href = a.getAttribute("href") || "";
      const m = href.match(/^\/([A-Za-z0-9_]{1,15})\/status\//);
      if (m) {
        const h = normalizeHandle(m[1]);
        if (h && !RESERVED_X_PATHS.has(h)) return h;
      }
    }

    // 2. Fallback: User-Name header link or @handle span
    const userLinks = scope.querySelectorAll('[data-testid="User-Name"] a[href^="/"]');
    for (const a of userLinks) {
      if (isIgnored(a)) continue;
      const href = (a.getAttribute("href") || "").split("?")[0];
      const m = href.match(/^\/([A-Za-z0-9_]{1,15})\/?$/);
      if (m) {
        const h = normalizeHandle(m[1]);
        if (h && !RESERVED_X_PATHS.has(h)) return h;
      }
    }

    const spans = scope.querySelectorAll("span");
    for (const sp of spans) {
      if (isIgnored(sp)) continue;
      const txt = (sp.textContent || "").trim();
      const m = txt.match(/^@([A-Za-z0-9_]{1,15})$/);
      if (m) {
        const h = normalizeHandle(m[1]);
        if (h && !RESERVED_X_PATHS.has(h)) return h;
      }
    }
    return "";
  }

  function extractTweetHandle(el) {
    const anchor = resolveLiveAnchor(el);
    if (!anchor) return "";
    const article = anchor.closest('article, [data-testid="tweet"]');
    const quoteFrame = anchor.closest('div[data-slot="embedded-tweet-frame"]');
    if (quoteFrame) {
      // Strictly search only inside the quoted container; never fall back to outer tweet
      return findHandleInScope(quoteFrame, false);
    }
    const nestedQuote = anchor.closest('[role="link"][tabindex="0"]');
    if (nestedQuote && article && article.contains(nestedQuote) && nestedQuote !== article) {
      return findHandleInScope(nestedQuote, false);
    }
    if (article) {
      return findHandleInScope(article, true);
    }
    const tile = anchor.closest('div[role="link"][data-href*="/status/"], a[href*="/status/"]');
    if (tile) {
      const h = extractHandleFromItem(tile);
      if (h) return h;
    }
    return "";
  }

  function findTweetUrlInScope(scope, ignoreNestedQuote) {
    if (!scope) return "";
    const isIgnored = (node) => {
      if (!ignoreNestedQuote) return false;
      const q = node.closest('div[data-slot="embedded-tweet-frame"], [role="link"][tabindex="0"]');
      return !!(q && q !== scope && scope.contains(q));
    };
    const statusLinks = scope.querySelectorAll('a[href*="/status/"]');
    for (const a of statusLinks) {
      if (isIgnored(a)) continue;
      const href = a.getAttribute("href") || "";
      const m = href.match(/^\/([A-Za-z0-9_]{1,15})\/status\/(\d+)/);
      if (m) {
        const h = normalizeHandle(m[1]);
        if (h && !RESERVED_X_PATHS.has(h)) {
          return `${location.origin}/${m[1]}/status/${m[2]}`;
        }
      }
    }
    return "";
  }

  function extractTweetUrl(el) {
    const anchor = resolveLiveAnchor(el);
    if (anchor) {
      const article = anchor.closest('article, [data-testid="tweet"]');
      const quoteFrame = anchor.closest('div[data-slot="embedded-tweet-frame"]');
      if (quoteFrame) {
        const u = findTweetUrlInScope(quoteFrame, false);
        if (u) return u;
      }
      const nestedQuote = anchor.closest('[role="link"][tabindex="0"]');
      if (nestedQuote && article && article.contains(nestedQuote) && nestedQuote !== article) {
        const u = findTweetUrlInScope(nestedQuote, false);
        if (u) return u;
      }
      if (article) {
        const u = findTweetUrlInScope(article, true);
        if (u) return u;
      }
    }
    return /\/status\/\d+/.test(location.pathname) ? location.href.split("?")[0] : "";
  }

  const MAX_CACHE_ENTRIES = 1500;
  function lruSet(map, key, val, limit = MAX_CACHE_ENTRIES) {
    if (!key) return;
    if (map.has(key)) {
      map.delete(key);
    } else if (map.size >= limit) {
      const oldest = map.keys().next().value;
      if (oldest !== undefined) map.delete(oldest);
    }
    map.set(key, val);
  }

  // Map mediaKey -> { score, ms, cached }
  const resultCache = new Map();
  // Map mediaKey -> { maxScore, count, targetCount, timedOut, captureMs, serverMs, totalMs, status, retrying }
  const frameResultCache = new Map();
  const VIDEO_READY_WAIT_MS = 2500;
  const frameInflightKeys = new Set();
  const frameRetryCounts = new Map();
  const frameAwaitReadyTimers = new Map();
  const frameAwaitTimedOutKeys = new Set();
  function clearAwaitVideoReady(mediaKey) {
    const timer = frameAwaitReadyTimers.get(mediaKey);
    if (timer) {
      clearTimeout(timer);
      frameAwaitReadyTimers.delete(mediaKey);
    }
  }
  // Sequential queue so off-screen video pre-sampling never contends with active playback
  const frameQueue = [];
  let frameWorkerRunning = false;
  // Map element -> { mediaKey, url, kind, badge, revealed, pending, lastSrc }
  const tracked = new WeakMap();
  const trackedEls = new Set();
  const scopeTrackedMedia = new WeakMap(); // scope -> Set<Element>
  const articleTrackedMedia = new WeakMap(); // article -> Set<Element>
  const videoContainerOwner = new WeakMap(); // container -> owning tracked element
  const reportedByMediaKey = new Map(); // mediaKey -> Set(verdict)

  function unindexTrackedElement(el, st) {
    if (!st) return;
    if (st.indexedScope) {
      const set = scopeTrackedMedia.get(st.indexedScope);
      if (set) set.delete(el);
      st.indexedScope = null;
    }
    if (st.indexedArticle) {
      const set = articleTrackedMedia.get(st.indexedArticle);
      if (set) set.delete(el);
      st.indexedArticle = null;
    }
  }

  function indexTrackedElement(el, st) {
    if (!el || !st) return;
    const scope = getMediaTweetScope(el).scope;
    const anchor = resolveLiveAnchor(el);
    const article = anchor ? anchor.closest('article, [data-testid="tweet"]') : null;
    if (st.indexedScope !== scope) {
      if (st.indexedScope) {
        const prev = scopeTrackedMedia.get(st.indexedScope);
        if (prev) prev.delete(el);
      }
      st.indexedScope = scope || null;
      if (scope) {
        let set = scopeTrackedMedia.get(scope);
        if (!set) {
          set = new Set();
          scopeTrackedMedia.set(scope, set);
        }
        set.add(el);
      }
    }
    if (st.indexedArticle !== article) {
      if (st.indexedArticle) {
        const prev = articleTrackedMedia.get(st.indexedArticle);
        if (prev) prev.delete(el);
      }
      st.indexedArticle = article || null;
      if (article) {
        let set = articleTrackedMedia.get(article);
        if (!set) {
          set = new Set();
          articleTrackedMedia.set(article, set);
        }
        set.add(el);
      }
    }
  }

  function detachInflight(el, oldMediaKey) {
    if (!oldMediaKey) return;
    const set = inflightByMediaKey.get(oldMediaKey);
    if (!set) return;
    set.delete(el);
    if (set.size === 0) {
      inflightByMediaKey.delete(oldMediaKey);
    }
  }

  function setReportedState(mediaKey, verdict, reported) {
    if (!mediaKey || (verdict !== "fp" && verdict !== "fn")) return;
    if (reported) {
      let set = reportedByMediaKey.get(mediaKey);
      if (!set) {
        set = new Set();
        reportedByMediaKey.set(mediaKey, set);
      }
      set.add(verdict);
      return;
    }
    const set = reportedByMediaKey.get(mediaKey);
    if (!set) return;
    set.delete(verdict);
    if (set.size === 0) reportedByMediaKey.delete(mediaKey);
  }

  function isReportedMedia(mediaKey, verdict) {
    const set = mediaKey ? reportedByMediaKey.get(mediaKey) : null;
    return !!(set && set.has(verdict));
  }

  function syncReportedMapFromReports(reports) {
    reportedByMediaKey.clear();
    if (!Array.isArray(reports)) return;
    for (const report of reports) {
      if (report && report.media_key && (report.verdict === "fp" || report.verdict === "fn")) {
        setReportedState(String(report.media_key), report.verdict, true);
      }
    }
  }

  // Pending batch queue
  const queue = [];
  let queueTimer = null;
  let nextReqId = 1;
  const inflightByMediaKey = new Map(); // mediaKey -> Set<imgEl>

  const ALLOWED_PATH_RE = /^\/(media|amplify_video_thumb|tweet_video_thumb|ext_tw_video_thumb|card_img|profile_images|profile_banners)\//;
  const EXCLUDED_PATH_RE = /^\/(emoji|semantic_core_img)\//;
  const VIDEO_CONTAINER_SELECTOR =
    'div[role="group"][aria-label="Video"], div[role="group"][aria-label="Embedded video"], div[role="group"][aria-label="GIF"], div[role="group"][aria-label="Animated GIF"], [data-testid="videoPlayer"], [data-testid="videoComponent"]';

  function isVideoThumbnailImg(img) {
    if (!(img instanceof HTMLImageElement)) return false;
    if ((img.getAttribute("alt") || "").trim() === "Video thumbnail") return true;
    if (img.closest(VIDEO_CONTAINER_SELECTOR)) return true;
    const trigger = img.closest('div[data-slot="xds-context-menu-trigger"]');
    if (trigger && trigger.parentElement && trigger.parentElement.querySelector(":scope > video")) {
      return true;
    }
    return false;
  }

  function classifyKind(img) {
    const rawSrc = img.currentSrc || img.getAttribute("src") || "";
    if (!rawSrc || rawSrc.startsWith("data:") || rawSrc.startsWith("blob:")) return null;

    let parsed;
    try {
      parsed = new URL(rawSrc, location.href);
    } catch {
      return null;
    }

    if (parsed.hostname !== "pbs.twimg.com") return null;
    if (EXCLUDED_PATH_RE.test(parsed.pathname)) return null;
    if (!ALLOWED_PATH_RE.test(parsed.pathname)) return null;

    const isProfilePath = parsed.pathname.startsWith("/profile_images/");
    if (isProfilePath && !settings.includeProfileIcons) {
      return null;
    }

    // Exclude avatars when profile icon checking is disabled
    if (
      !settings.includeProfileIcons &&
      img.closest('div.x-avatar, [data-testid="Tweet-User-Avatar"], [data-post-avatar="true"]')
    ) {
      return null;
    }

    const rect = img.getBoundingClientRect();
    const w = Math.max(rect.width, img.naturalWidth || 0, parseFloat(img.getAttribute("width")) || 0);
    const h = Math.max(rect.height, img.naturalHeight || 0, parseFloat(img.getAttribute("height")) || 0);
    if (isProfilePath) {
      if (w > 0 && h > 0 && w < 24 && h < 24) return null;
      return "avatar";
    }
    // Skip tiny icons; note quote-tweet thumbnails can be 96x96 so 48px is a safe floor
    if (w > 0 && h > 0 && w < 48 && h < 48) return null;

    if (parsed.pathname.startsWith("/media/")) {
      if (isVideoThumbnailImg(img)) {
        return settings.includeVideoThumbs || settings.multiFrameVideo ? "video_thumb" : null;
      }
      return "photo";
    }
    if (parsed.pathname.startsWith("/profile_banners/")) return "banner";
    if (
      parsed.pathname.startsWith("/amplify_video_thumb/") ||
      parsed.pathname.startsWith("/tweet_video_thumb/") ||
      parsed.pathname.startsWith("/ext_tw_video_thumb/")
    ) {
      return settings.includeVideoThumbs || settings.multiFrameVideo ? "video_thumb" : null;
    }
    if (parsed.pathname.startsWith("/card_img/")) {
      return settings.includeCardImages ? "card_img" : null;
    }
    return null;
  }

  function mediaKeyFromUrl(urlStr) {
    return DG.mediaKeyFromUrl(urlStr);
  }

  // Block hover/click events from triggering X's autoplay while locked (keep badge clickable).
  for (const evtName of ["mouseenter", "mouseover", "pointerenter", "pointerover", "pointerdown", "click"]) {
    document.addEventListener(
      evtName,
      (ev) => {
        const t = ev.target;
        if (!(t instanceof Element)) return;
        if (t.closest(".dr2g-controls, .dr2g-badge, .dr2g-subbtn")) return;
        const locked = t.closest(".dr2g-video-locked");
        if (!locked) return;
        ev.stopPropagation();
        if (evtName === "click" || evtName === "pointerdown") {
          ev.preventDefault();
        }
        locked.querySelectorAll("video").forEach((v) => {
          suppressNextPauseAndPause(v);
        });
      },
      true
    );
  }

  const suppressedPauseVideos = new WeakMap();

  function suppressNextPauseAndPause(v) {
    if (!v || v.paused) return;
    const prevTimer = suppressedPauseVideos.get(v);
    if (prevTimer) clearTimeout(prevTimer);
    const timer = setTimeout(() => {
      suppressedPauseVideos.delete(v);
    }, 250);
    suppressedPauseVideos.set(v, timer);
    v.pause();
  }

  document.addEventListener(
    "pause",
    (ev) => {
      const t = ev.target;
      if (!(t instanceof HTMLVideoElement)) return;
      const timer = suppressedPauseVideos.get(t);
      if (!timer) return;
      clearTimeout(timer);
      suppressedPauseVideos.delete(t);
      ev.stopImmediatePropagation();
    },
    true
  );

  // Hard playback freeze: pause immediately if X starts a <video> inside a locked container or keyword-blocked tweet.
  for (const evtName of ["play", "playing", "canplay", "timeupdate"]) {
    document.addEventListener(
      evtName,
      (ev) => {
        const t = ev.target;
        if (
          t instanceof HTMLVideoElement &&
          t.closest(".dr2g-video-locked, .dr2g-tweet-keyword-blocked")
        ) {
          if (evtName === "play" || evtName === "playing" || !t.paused) {
            t.dataset.dr2gBlockedPlay = "1";
          }
          suppressNextPauseAndPause(t);
          ev.stopImmediatePropagation();
        }
      },
      true
    );
  }

  // Match the exact shared wrapper of <video> and <img alt="Video thumbnail">.
  // NOTE: X.com nests an INNER div[data-press-control][data-slot="xds-context-menu-trigger"]
  // that is a SIBLING of <video> — never match div[data-press-control] directly!
  function findVideoContainer(img) {
    const outer = img.closest(VIDEO_CONTAINER_SELECTOR);
    if (outer) return outer;
    // Promoted/ad video cards omit role="group" — parent of xds-context-menu-trigger wraps both
    const trigger = img.closest('div[data-slot="xds-context-menu-trigger"]');
    if (trigger && trigger.parentElement && trigger.parentElement.querySelector("video")) {
      return trigger.parentElement;
    }
    const isStop = (el) => !el || el.matches('article, [data-testid="tweet"], main, body, html');
    if (img instanceof HTMLVideoElement) {
      return img.parentElement && !isStop(img.parentElement) ? img.parentElement : null;
    }
    let cur = img.parentElement;
    for (let i = 0; i < 4 && cur && !isStop(cur); i++) {
      if (cur.querySelector("video")) return cur;
      cur = cur.parentElement;
    }
    return null;
  }

  function isProminentlyInView(el) {
    if (!(el instanceof Element)) return false;
    const r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return false;
    const vh = window.innerHeight || 0;
    const overlap = Math.min(r.bottom, vh) - Math.max(r.top, 0);
    return overlap >= 0.4 * r.height;
  }

  function unlockContainer(container) {
    if (!container) return;
    container.classList.remove("dr2g-video-locked");
    container.querySelectorAll("video, img").forEach((v) => {
      v.classList.remove("dr2g-blur", "dr2g-pending-blur");
      if (v instanceof HTMLVideoElement && v.dataset.dr2gBlockedPlay === "1") {
        delete v.dataset.dr2gBlockedPlay;
        if (
          v.paused &&
          !v.closest(".dr2g-tweet-keyword-blocked") &&
          isProminentlyInView(v) &&
          !hasOtherActiveVideoOnScreen(v)
        ) {
          v.play().catch(() => {});
        }
      }
    });
  }

  function untrackElement(el) {
    if (!el) return;
    const scopeInfo = getMediaTweetScope(el);
    const st = tracked.get(el);
    try {
      io.unobserve(el);
    } catch {}
    unindexTrackedElement(el, st);
    trackedEls.delete(el);
    tracked.delete(el);
    el.classList.remove("dr2g-blur", "dr2g-pending-blur");
    if (st) {
      detachInflight(el, st.mediaKey);
      if (st.controls && st.controls.parentElement) {
        const host = st.controls.parentElement;
        st.controls.remove();
        host.classList.remove("dr2g-host-rel", "dr2g-badge-hover");
      }
      if (st.lastVideoContainer && videoContainerOwner.get(st.lastVideoContainer) === el) {
        videoContainerOwner.delete(st.lastVideoContainer);
      }
      if (st.lockedContainers) {
        for (const c of st.lockedContainers) {
          const owner = videoContainerOwner.get(c);
          if (!owner || owner === el) {
            unlockContainer(c);
          }
        }
        st.lockedContainers.clear();
      }
    }
    if (scopeInfo.scope) {
      syncTweetTextBlurForScope(scopeInfo.scope, scopeInfo.ignoreNestedQuote);
    }
  }

  function setContainerVideoLock(img, container, shouldLock) {
    const st = tracked.get(img);
    if (!st) return;
    if (!st.lockedContainers) st.lockedContainers = new Set();

    // Always unlock any previous container this img locked (prevents stale locks if DOM changes)
    for (const prev of st.lockedContainers) {
      if (!shouldLock || prev !== container) {
        if (prev.classList.contains("dr2g-video-locked")) {
          unlockContainer(prev);
        }
        st.lockedContainers.delete(prev);
      }
    }

    if (shouldLock && container) {
      st.lockedContainers.add(container);
      container.classList.add("dr2g-video-locked");
      container.querySelectorAll("video").forEach((v) => {
        if (!v.paused) {
          v.dataset.dr2gBlockedPlay = "1";
          suppressNextPauseAndPause(v);
        }
      });
    } else if (container && container.classList.contains("dr2g-video-locked")) {
      unlockContainer(container);
    }
  }

  function findBadgeHost(img) {
    // For video/GIF thumbnails, mount on the video wrapper so the badge sits above <video>
    const st = tracked.get(img);
    if (st && st.kind === "video_thumb") {
      const container = findVideoContainer(img);
      if (container) {
        if (getComputedStyle(container).position === "static") {
          container.classList.add("dr2g-host-rel");
        }
        return container;
      }
    }
    // Prefer a direct positioned container around the image
    const parent = img.parentElement;
    if (!parent) return null;
    const style = getComputedStyle(parent);
    if (style.position === "static") {
      parent.classList.add("dr2g-host-rel");
    }
    return parent;
  }

  function pruneHostControls(host, keepControls) {
    if (!host) return;
    host.querySelectorAll(":scope > .dr2g-controls, :scope > .dr2g-badge").forEach((node) => {
      if (node !== keepControls) {
        node.remove();
      }
    });
  }

  function ensureBadge(img) {
    const state = tracked.get(img);
    const host = findBadgeHost(img);
    if (!host) return null;

    if (state && state.badge && state.badge.isConnected && state.controls && state.controls.isConnected) {
      if (state.controls.parentElement !== host) {
        host.appendChild(state.controls);
      }
      pruneHostControls(host, state.controls);
      return state.badge;
    }

    if (state && state.controls && state.controls.parentElement) {
      state.controls.remove();
    }

    const controls = document.createElement("div");
    controls.className = "dr2g-controls";

    const badge = document.createElement("button");
    badge.type = "button";
    badge.className = "dr2g-badge dr2g-hidden";
    badge.addEventListener("click", (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      const st = tracked.get(img);
      if (!st || isTrustedEl(st)) return;
      const thr = getActiveThreshold();
      const effectiveScore = getEffectiveVideoScore(st, thr);
      const isScoreBlock = st.hasResult && effectiveScore >= thr;
      const isUncheckedBlock =
        st.kind === "video_thumb" &&
        settings.multiFrameVideo &&
        st.hasResult &&
        st.score < thr &&
        st.frameStats &&
        st.frameStats.count === 0 &&
        UNCHECKED_STATUSES.has(st.frameStats.status);
      if (isScoreBlock || isUncheckedBlock) {
        const nextRevealed = !st.revealed;
        st.revealed = nextRevealed;
        applyVisualState(img);
        for (const other of trackedEls) {
          if (other === img) continue;
          const ost = tracked.get(other);
          if (ost && ost.mediaKey === st.mediaKey && ost.controls && ost.controls.parentElement === host) {
            ost.revealed = nextRevealed;
            applyVisualState(other);
          }
        }
      }
    });

    const retryBtn = document.createElement("button");
    retryBtn.type = "button";
    retryBtn.className = "dr2g-subbtn dr2g-retry-btn dr2g-hidden";
    retryBtn.textContent = "Retry";
    setTooltip(retryBtn, "Check video frames again.");
    retryBtn.addEventListener("click", (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      retrySingleVideo(img);
    });

    const trustBtn = document.createElement("button");
    trustBtn.type = "button";
    trustBtn.className = "dr2g-subbtn dr2g-trust-btn dr2g-hidden";
    trustBtn.addEventListener("click", (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      const st = tracked.get(img);
      if (st && st.handle) {
        trustHandle(st.handle);
      }
    });

    const reportFpBtn = document.createElement("button");
    reportFpBtn.type = "button";
    reportFpBtn.className = "dr2g-subbtn dr2g-report-btn dr2g-hidden";
    reportFpBtn.textContent = "Not a spoiler";
    setTooltip(reportFpBtn, "Report that this isn't a spoiler.");
    reportFpBtn.addEventListener("click", (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      toggleReport(img, "fp");
    });

    const reportFnBtn = document.createElement("button");
    reportFnBtn.type = "button";
    reportFnBtn.className = "dr2g-subbtn dr2g-report-btn dr2g-hidden";
    reportFnBtn.textContent = "Missed spoiler";
    setTooltip(reportFnBtn, "Report a missed spoiler.");
    reportFnBtn.addEventListener("click", (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      toggleReport(img, "fn");
    });

    const subrow = document.createElement("div");
    subrow.className = "dr2g-subrow";
    subrow.appendChild(retryBtn);
    subrow.appendChild(trustBtn);
    subrow.appendChild(reportFpBtn);
    subrow.appendChild(reportFnBtn);

    controls.appendChild(badge);
    controls.appendChild(subrow);
    pruneHostControls(host, null);
    host.appendChild(controls);
    if (state) {
      state.controls = controls;
      state.badge = badge;
      state.subrow = subrow;
      state.retryBtn = retryBtn;
      state.trustBtn = trustBtn;
      state.reportFpBtn = reportFpBtn;
      state.reportFnBtn = reportFnBtn;
    }
    return badge;
  }

  function resolveVideoContainer(img, st) {
    const found = findVideoContainer(img);
    if (found) {
      if (st) st.lastVideoContainer = found;
      return found;
    }
    if (st && st.lastVideoContainer && st.lastVideoContainer.isConnected) {
      return st.lastVideoContainer;
    }
    return null;
  }

  function isTrackedLive(el, st) {
    if (el && el.isConnected) return true;
    if (!st) return false;
    if (st.controls && st.controls.isConnected) return true;
    if (st.badge && st.badge.isConnected) return true;
    if (st.lastVideoContainer && st.lastVideoContainer.isConnected) return true;
    return false;
  }

  function syncReportButton(btn, st, verdict) {
    if (!btn) return;
    const reported = isReportedMedia(st && st.mediaKey, verdict);
    btn.textContent = reported ? "Undo" : verdict === "fp" ? "Not a spoiler" : "Missed spoiler";
    btn.classList.toggle("dr2g-reporting", reported);
    setTooltip(
      btn,
      reported
        ? "Remove this report."
        : verdict === "fp"
          ? "Report that this isn't a spoiler."
          : "Report a missed spoiler."
    );
  }

  function syncReportButtons(st) {
    syncReportButton(st.reportFpBtn, st, "fp");
    syncReportButton(st.reportFnBtn, st, "fn");
  }

  function updateSubButtons(st, showRetry, showTrust, showReportFp = false, showReportFn = false) {
    if (st.retryBtn) {
      st.retryBtn.classList.toggle("dr2g-hidden", !showRetry);
    }
    if (st.trustBtn) {
      if (showTrust && st.handle) {
        st.trustBtn.textContent = `Trust @${st.handle}`;
        setTooltip(st.trustBtn, `Don't check media from @${st.handle}.`);
        st.trustBtn.classList.remove("dr2g-hidden");
      } else {
        st.trustBtn.classList.add("dr2g-hidden");
      }
    }
    if (st.reportFpBtn) {
      st.reportFpBtn.classList.toggle("dr2g-hidden", !showReportFp);
    }
    if (st.reportFnBtn) {
      st.reportFnBtn.classList.toggle("dr2g-hidden", !showReportFn);
    }
    syncReportButtons(st);
  }

  function formatReportError(resp, actionLabel) {
    if (resp && (resp.uploadStatus === 429 || resp.uploadError === "rate_limited")) {
      return "Report limit reached. Try again later.";
    }
    if (resp && (resp.uploadStatus === 503 || resp.uploadError === "busy")) {
      return "Report server is busy. Try again later.";
    }
    if (resp && resp.uploadError === "unreachable") {
      return "Couldn't reach report server. Check your connection.";
    }
    if (resp && resp.uploadStatus) {
      return `${actionLabel} failed (HTTP ${resp.uploadStatus})`;
    }
    return `${actionLabel} failed`;
  }

  function reportTrackedElement(img, verdict) {
    if (!img || (verdict !== "fp" && verdict !== "fn")) return false;
    const st = tracked.get(img);
    if (!st) return false;
    const thr = getActiveThreshold();
    const score = st.hasResult ? getEffectiveVideoScore(st, thr) : null;
    const mediaKey = st.mediaKey || "";
    const payload = {
      verdict,
      tweet_url: extractTweetUrl(img),
      media_url: st.url || "",
      media_key: mediaKey,
      kind: st.kind === "banner" ? "photo" : (st.kind || "photo"),
      score: typeof score === "number" && Number.isFinite(score) ? Number(score.toFixed(4)) : null,
      threshold: Number(thr.toFixed(4)),
      model_id: st.modelId || activeModelId || "danganguard",
      backend: activeBackend || "unknown",
      ts: new Date().toISOString(),
    };
    setReportedState(mediaKey, verdict, true);
    syncReportButtons(st);
    syncPopoverButtonsForMediaKey(mediaKey);
    syncActionBarForEl(img);
    showToast("Sending report…");
    if (chrome.runtime && chrome.runtime.id) {
      chrome.runtime.sendMessage({ type: "SUBMIT_REPORT", payload }, (resp) => {
        if (chrome.runtime.lastError || !resp || !resp.ok) {
          setReportedState(mediaKey, verdict, false);
          syncReportButtons(st);
          syncPopoverButtonsForMediaKey(mediaKey);
          syncActionBarForEl(img);
          showToast(formatReportError(resp, "Report"), true);
        } else {
          showToast(verdict === "fp" ? "Reported as not a spoiler" : "Reported as missed spoiler");
        }
      });
    }
    return true;
  }

  function unreportTrackedElement(img, verdict) {
    const st = tracked.get(img);
    if (!st) return false;
    const mediaKey = st.mediaKey || "";
    if (!mediaKey) return false;
    setReportedState(mediaKey, verdict, false);
    syncReportButtons(st);
    syncPopoverButtonsForMediaKey(mediaKey);
    syncActionBarForEl(img);
    showToast("Removing report…");
    if (chrome.runtime && chrome.runtime.id) {
      chrome.runtime.sendMessage(
        { type: "REMOVE_REPORT", payload: { media_key: mediaKey, verdict } },
        (resp) => {
          if (chrome.runtime.lastError || !resp || !resp.ok) {
            setReportedState(mediaKey, verdict, true);
            syncReportButtons(st);
            syncPopoverButtonsForMediaKey(mediaKey);
            syncActionBarForEl(img);
            showToast(formatReportError(resp, "Undo"), true);
          } else {
            showToast("Report removed");
          }
        }
      );
    }
    return true;
  }

  function toggleReport(img, verdict) {
    const st = tracked.get(img);
    if (!st) return;
    if (isReportedMedia(st.mediaKey, verdict)) {
      unreportTrackedElement(img, verdict);
    } else {
      reportTrackedElement(img, verdict);
    }
  }

  function isCompactMediaTarget(img, host, st) {
    if (st && st.kind === "avatar") {
      return true;
    }
    if (
      img instanceof Element &&
      img.closest('aside, a[href^="/i/trending/"], div[role="link"][data-href^="/i/trending/"], div[role="link"][data-href^="/search"]')
    ) {
      return true;
    }
    const target = host || img;
    if (target instanceof Element) {
      const r = target.getBoundingClientRect();
      if ((r.width > 0 && r.width < 150) || (r.height > 0 && r.height < 110)) {
        return true;
      }
    }
    return false;
  }

  function applyVisualState(img) {
    const st = tracked.get(img);
    if (!st) return;

    const isVideo = st.kind === "video_thumb";
    const container = isVideo ? resolveVideoContainer(img, st) : null;
    const badge = st.badge || ensureBadge(img);
    const host = st.controls && st.controls.parentElement;
    if (host) host.classList.toggle("dr2g-badge-hover", !settings.showBadges);
    const showDetails = settings.badgeVerbosity === "detailed";
    const compact = isCompactMediaTarget(img, host, st);
    if (st.controls) {
      st.controls.classList.toggle("dr2g-controls-compact", compact);
      st.controls.classList.remove(
        "dr2g-controls-compact-center",
        "dr2g-controls-centered",
        "dr2g-safe-hidden-mode"
      );
    }

    const activeTooltipTarget = getActiveTooltipTarget ? getActiveTooltipTarget() : null;
    if (activeTooltipTarget && st.controls && st.controls.contains(activeTooltipTarget)) {
      hideTooltip();
    }
    if (!settings.enabled) {
      img.classList.remove("dr2g-blur", "dr2g-pending-blur");
      setContainerVideoLock(img, container, false);
      if (badge) badge.classList.add("dr2g-hidden");
      if (host) host.classList.remove("dr2g-badge-hover", "dr2g-host-rel");
      updateSubButtons(st, false, false);
      syncTweetTextBlurForEl(img);
      return;
    }

    if (isTrustedEl(st)) {
      img.classList.remove("dr2g-blur", "dr2g-pending-blur");
      setContainerVideoLock(img, container, false);
      if (badge) {
        badge.className = "dr2g-badge dr2g-allow";
        badge.textContent = `Trusted @${st.handle}`;
        setTooltip(
          badge,
          showDetails
            ? `Media from @${st.handle} is never checked.`
            : "Trusted account. Not checked."
        );
      }
      updateSubButtons(st, false, false);
      syncTweetTextBlurForEl(img);
      return;
    }

    if (st.error) {
      img.classList.remove("dr2g-blur", "dr2g-pending-blur");
      setContainerVideoLock(img, container, false);
      if (badge) {
        badge.className = "dr2g-badge dr2g-err";
        badge.textContent = st.serverOff ? "Offline" : "Error";
        setTooltip(
          badge,
          showDetails
            ? `danganguard error: ${st.error}`
            : st.serverOff
              ? "Spoiler engine is offline. Open danganguard for details."
              : "Couldn't check this media."
        );
      }
      updateSubButtons(st, false, false);
      syncTweetTextBlurForEl(img);
      return;
    }

    if (!st.hasResult) {
      if (settings.hideWhileScanning) {
        img.classList.add("dr2g-pending-blur");
        setContainerVideoLock(img, container, true);
      } else {
        img.classList.remove("dr2g-pending-blur");
        setContainerVideoLock(img, container, false);
      }
      img.classList.remove("dr2g-blur");
      if (badge) {
        badge.className = "dr2g-badge dr2g-scan";
        badge.textContent = "Checking…";
        setTooltip(badge, "Checking this media…");
      }
      updateSubButtons(st, false, false);
      syncTweetTextBlurForEl(img);
      return;
    }

    img.classList.remove("dr2g-pending-blur");
    const framesChecking =
      st.kind === "video_thumb" &&
      settings.multiFrameVideo &&
      st.score < getActiveThreshold() &&
      (frameInflightKeys.has(st.mediaKey) || frameAwaitReadyTimers.has(st.mediaKey));
    const fs = st.frameStats;
    const isUncheckedBlock =
      st.kind === "video_thumb" &&
      settings.multiFrameVideo &&
      st.score < getActiveThreshold() &&
      fs &&
      fs.count === 0 &&
      UNCHECKED_STATUSES.has(fs.status);
    const thr = getActiveThreshold();
    const effectiveScore = getEffectiveVideoScore(st, thr);
    const blocked = effectiveScore >= thr;
    const frameTag = (() => {
      if (st.kind !== "video_thumb") return "";
      if (fs && fs.count > 0) {
        const countLbl =
          fs.targetCount && fs.count < fs.targetCount ? `${fs.count}/${fs.targetCount}F` : `${fs.count}F`;
        return ` · ${countLbl} ${fs.totalMs.toFixed(0)}ms`;
      }
      if (fs && fs.status === "cors") {
        return " · CORS";
      }
      if (fs && fs.status === "playing_skip") {
        return " · thumbnail";
      }
      if (fs && UNCHECKED_STATUSES.has(fs.status)) {
        return ` · ${uncheckedLabelForStatus(fs.status)}`;
      }
      if (framesChecking) {
        return " · checking…";
      }
      return settings.multiFrameVideo ? " · thumbnail" : "";
    })();
    const timingTag = (() => {
      if (st.kind === "video_thumb") return frameTag;
      if (!showDetails || typeof st.ms !== "number" || !Number.isFinite(st.ms)) return "";
      return st.cached || st.ms <= 0 ? " · cached" : ` · ${st.ms.toFixed(0)}ms`;
    })();
    const frameNote = (() => {
      if (fs && fs.count > 0) {
        const partialNote =
          fs.timedOut && fs.timedOut > 0
            ? `, ${fs.timedOut} frame${fs.timedOut === 1 ? "" : "s"} timed out`
            : "";
        return ` | ${fs.count}/${fs.targetCount || fs.count} frames${partialNote}: capture ${fs.captureMs.toFixed(0)}ms + server ${fs.serverMs.toFixed(0)}ms = ${fs.totalMs.toFixed(0)}ms (max ${fs.maxScore.toFixed(3)})`;
      }
      if (fs && fs.status === "playing_skip") {
        return " | frames skipped (video is already playing on screen)";
      }
      if (fs && UNCHECKED_STATUSES.has(fs.status)) {
        const retryNote = fs.retrying ? " (will retry once)" : "";
        return ` | frames not checked: ${uncheckedReasonForStatus(fs.status)}${retryNote}`;
      }
      if (framesChecking) {
        return " | checking video frames…";
      }
      return "";
    })();
    const timingNote = (() => {
      if (st.kind === "video_thumb") return frameNote;
      if (typeof st.ms !== "number" || !Number.isFinite(st.ms)) return "";
      return st.cached || st.ms <= 0 ? " | cached" : ` | checked in ${st.ms.toFixed(1)}ms`;
    })();

    if (framesChecking && settings.hideWhileScanning && !st.revealed && !isUncheckedBlock) {
      // Never freeze a video that is already actively playing on screen (e.g. a
      // duplicate view sharing the same mediaKey while another copy is queued).
      if (!isVideoActivelyPlayingOnScreen(container)) {
        img.classList.remove("dr2g-blur");
        img.classList.add("dr2g-pending-blur");
        setContainerVideoLock(img, container, true);
        if (badge) {
          badge.className = "dr2g-badge dr2g-scan";
          badge.textContent = showDetails
            ? `${st.score.toFixed(2)} · Checking frames…`
            : "Checking frames…";
          setTooltip(
            badge,
            showDetails
              ? `Thumbnail is clear (${st.score.toFixed(4)}). Checking video frames…`
              : "Checking video frames…"
          );
        }
        updateSubButtons(st, false, false);
        syncTweetTextBlurForEl(img);
        return;
      }
    }

    if (blocked && !st.revealed) {
      img.classList.add("dr2g-blur");
      setContainerVideoLock(img, container, true);
      recordSpoilerBlocked(`media:${st.mediaKey}`);
      if (st.controls && compact) {
        st.controls.classList.add("dr2g-controls-compact-center");
      } else if (st.controls && !settings.useLegacyBadges) {
        st.controls.classList.add("dr2g-controls-centered");
      }
      if (badge) {
        badge.className = "dr2g-badge dr2g-blocked";
        badge.textContent = compact
          ? "Show"
          : `Hidden ${effectiveScore.toFixed(2)}${showDetails ? timingTag : ""} · Show`;
        setTooltip(
          badge,
          showDetails
            ? `Score ${effectiveScore.toFixed(4)} ≥ ${getActiveThreshold().toFixed(4)}${timingNote}. Click to show.`
            : `Spoiler detected (${effectiveScore.toFixed(2)}). Click to show.`
        );
      }
      updateSubButtons(st, false, !compact && !!st.handle && !!settings.showTrustWhileHidden, !compact);
    } else if (blocked && st.revealed) {
      img.classList.remove("dr2g-blur");
      setContainerVideoLock(img, container, false);
      if (badge) {
        badge.className = "dr2g-badge dr2g-revealed";
        badge.textContent = compact
          ? "Hide"
          : `Shown ${effectiveScore.toFixed(2)}${showDetails ? timingTag : ""} · Hide`;
        setTooltip(
          badge,
          showDetails
            ? `Score ${effectiveScore.toFixed(4)} ≥ ${getActiveThreshold().toFixed(4)}${timingNote}. Click to hide.`
            : "Click to hide."
        );
      }
      updateSubButtons(st, false, !compact && !!st.handle, !compact);
    } else if (isUncheckedBlock && !st.revealed) {
      img.classList.add("dr2g-blur");
      setContainerVideoLock(img, container, true);
      if (st.controls && compact) {
        st.controls.classList.add("dr2g-controls-compact-center");
      } else if (st.controls && !settings.useLegacyBadges) {
        st.controls.classList.add("dr2g-controls-centered");
      }
      if (badge) {
        const lbl = uncheckedLabelForStatus(fs.status);
        const retryTag = fs.retrying ? " · retrying" : "";
        badge.className = "dr2g-badge dr2g-err";
        badge.textContent = compact
          ? "Show"
          : showDetails
            ? `Unchecked · ${lbl}${retryTag} · Show`
            : "Unchecked · Show";
        setTooltip(
          badge,
          showDetails
            ? `Thumbnail is clear (${st.score.toFixed(4)}), but frames weren't checked: ${uncheckedReasonForStatus(fs.status)}${fs.retrying ? " (will retry once)" : ""}. Click to show.`
            : "Couldn't check video frames. Click to show."
        );
      }
      updateSubButtons(st, !(fs && fs.retrying), !compact && !!st.handle && !!settings.showTrustWhileHidden, !compact);
    } else if (isUncheckedBlock && st.revealed) {
      img.classList.remove("dr2g-blur");
      setContainerVideoLock(img, container, false);
      if (badge) {
        const lbl = uncheckedLabelForStatus(fs.status);
        badge.className = "dr2g-badge dr2g-revealed";
        badge.textContent = compact
          ? "Hide"
          : showDetails ? `Shown · ${lbl} · Hide` : "Shown · Hide";
        setTooltip(
          badge,
          showDetails
            ? `Thumbnail is clear (${st.score.toFixed(4)}), frames weren't checked: ${uncheckedReasonForStatus(fs.status)}. Click to hide.`
            : "Click to hide."
        );
      }
      updateSubButtons(st, !(fs && fs.retrying), !compact && !!st.handle, !compact);
    } else {
      img.classList.remove("dr2g-blur");
      setContainerVideoLock(img, container, false);
      const canShowSafeReport = st.kind !== "avatar" && !compact;
      if (!settings.useLegacyBadges && !settings.showBadges) {
        if (st.controls) st.controls.classList.add("dr2g-safe-hidden-mode");
        if (badge) {
          badge.className = "dr2g-badge dr2g-hidden";
          badge.textContent = "";
        }
        updateSubButtons(st, false, false, false, false);
      } else {
        if (badge) {
          if (st.kind === "avatar") {
            badge.className = "dr2g-badge dr2g-hidden";
          } else {
            badge.className = "dr2g-badge dr2g-allow";
            badge.textContent = `${effectiveScore.toFixed(2)}${!compact && showDetails ? timingTag : ""}`;
            setTooltip(
              badge,
              showDetails
                ? `Not a spoiler (${st.kind}): score ${effectiveScore.toFixed(4)} is below ${thr.toFixed(4)}${timingNote}.`
                : "Not a spoiler."
            );
          }
        }
        const anchor = resolveLiveAnchor(img);
        const inTweetArticle = !!(anchor && anchor.closest('article, [data-testid="tweet"]'));
        updateSubButtons(st, false, false, false, canShowSafeReport && (settings.useLegacyBadges || !inTweetArticle));
      }
    }
    syncTweetTextBlurForEl(img);
    syncActionBarForEl(img);
  }

  const deferredVideoRetryBound = new WeakSet();

  function waitForVideoEvent(video, eventName, timeoutMs) {
    return new Promise((resolve) => {
      let done = false;
      const finish = (ok) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        video.removeEventListener(eventName, onEv);
        resolve(ok);
      };
      const onEv = () => finish(true);
      const timer = setTimeout(() => finish(false), timeoutMs);
      video.addEventListener(eventName, onEv, { once: true });
    });
  }

  let sharedCaptureOffscreen = null;
  let sharedCaptureOffscreenCtx = null;

  function blobToDataUrl(blob) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(typeof reader.result === "string" ? reader.result : "");
      reader.onerror = () => reject(reader.error || new Error("readAsDataURL failed"));
      reader.readAsDataURL(blob);
    });
  }

  function waitNextRaf() {
    return new Promise((resolve) => requestAnimationFrame(() => resolve()));
  }

  function drawVideoFrameB64Sync(video, cw, ch) {
    const canvas = document.createElement("canvas");
    canvas.width = cw;
    canvas.height = ch;
    const ctx = canvas.getContext("2d");
    if (!ctx) return { dataUrl: null, error: "no_ctx" };
    ctx.drawImage(video, 0, 0, cw, ch);
    try {
      return { dataUrl: canvas.toDataURL("image/jpeg", VIDEO_FRAME_QUALITY), error: null };
    } catch (err) {
      if (err && err.name === "SecurityError") return { dataUrl: null, error: "cors" };
      return { dataUrl: null, error: String(err) };
    }
  }

  async function captureVideoFrameDataUrl(video) {
    const vw = video.videoWidth || 0;
    const vh = video.videoHeight || 0;
    if (vw === 0 || vh === 0) return { dataUrl: null, error: "no_dimensions" };
    const scale = Math.min(1, VIDEO_FRAME_MAX_DIM / Math.max(vw, vh));
    const cw = Math.max(1, Math.round(vw * scale));
    const ch = Math.max(1, Math.round(vh * scale));
    if (!document.hidden) {
      await waitNextRaf();
    }
    if (typeof createImageBitmap === "function" && typeof OffscreenCanvas === "function") {
      try {
        const bmp = await createImageBitmap(video, {
          resizeWidth: cw,
          resizeHeight: ch,
          resizeQuality: "low",
        });
        try {
          if (!sharedCaptureOffscreen) {
            sharedCaptureOffscreen = new OffscreenCanvas(cw, ch);
            sharedCaptureOffscreenCtx = sharedCaptureOffscreen.getContext("2d");
          } else if (
            sharedCaptureOffscreen.width !== cw ||
            sharedCaptureOffscreen.height !== ch
          ) {
            sharedCaptureOffscreen.width = cw;
            sharedCaptureOffscreen.height = ch;
          }
          if (sharedCaptureOffscreenCtx) {
            sharedCaptureOffscreenCtx.drawImage(bmp, 0, 0);
            const blob = await sharedCaptureOffscreen.convertToBlob({
              type: "image/jpeg",
              quality: VIDEO_FRAME_QUALITY,
            });
            const dataUrl = await blobToDataUrl(blob);
            return { dataUrl, error: null };
          }
        } finally {
          bmp.close();
        }
      } catch (err) {
        if (err && err.name === "SecurityError") return { dataUrl: null, error: "cors" };
        // Fall through to 2D canvas fallback on non-CORS errors.
      }
    }
    return drawVideoFrameB64Sync(video, cw, ch);
  }

  function isVideoActivelyPlayingOnScreen(container) {
    if (!container) return false;
    const videos = container.querySelectorAll("video");
    for (const v of videos) {
      if (v.dataset.dr2gSampling === "1") continue;
      if (v.paused || (v.readyState < 2 && v.currentTime < 0.05)) continue;
      const rect = v.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0 && rect.top <= window.innerHeight + 50 && rect.bottom >= -50) {
        return true;
      }
    }
    return false;
  }

  function hasOtherActiveVideoOnScreen(excludeVideo) {
    const videos = document.querySelectorAll("video");
    for (const v of videos) {
      if (v === excludeVideo) continue;
      if (v.dataset.dr2gSampling === "1") continue;
      if (v.paused || (v.readyState < 2 && v.currentTime < 0.05)) continue;
      const r = v.getBoundingClientRect();
      if (r.width > 0 && r.height > 0 && r.top < window.innerHeight && r.bottom > 0) {
        return true;
      }
    }
    return false;
  }

  function isOffscreenOrUnstarted(video) {
    const rect = video.getBoundingClientRect();
    // Completely off-screen below or above viewport (with small buffer)
    if (rect.top > window.innerHeight + 50 || rect.bottom < -50) {
      return true;
    }
    // Or on-screen but paused at the start, not yet decoded, or locked by us before playback
    if (
      (video.paused && (video.currentTime < 0.1 || !!video.closest(".dr2g-video-locked"))) ||
      (video.readyState < 2 && video.currentTime < 0.05)
    ) {
      return true;
    }
    return false;
  }

  function yieldToBrowser() {
    return new Promise((resolve) => {
      if (typeof requestIdleCallback === "function") {
        requestIdleCallback(() => resolve(), { timeout: 200 });
      } else {
        setTimeout(resolve, 30);
      }
    });
  }

  async function captureViaBlobVideo(src, t0) {
    if (!src || !src.startsWith("https://video.twimg.com/")) {
      return { frames: [], targetCount: 0, timedOut: 0, status: "cors", captureMs: performance.now() - t0 };
    }
    let objUrl = null;
    let tempVideo = null;
    const frames = [];
    let status = "ok";
    let targetCount = 0;
    let timedOut = 0;
    let prevDataUrl = null;
    let consecutiveTimeouts = 0;

    const blobController = new AbortController();
    const blobTimer = setTimeout(() => blobController.abort(), BLOB_VIDEO_TIMEOUT_MS);
    try {
      const resp = await fetch(src, { credentials: "omit", signal: blobController.signal });
      if (!resp.ok) {
        return { frames: [], targetCount: 0, timedOut: 0, status: "cors", captureMs: performance.now() - t0 };
      }
      const contentLen = Number(resp.headers.get("content-length") || 0);
      if (contentLen > BLOB_VIDEO_MAX_BYTES) {
        blobController.abort();
        return { frames: [], targetCount: 0, timedOut: 0, status: "too_large", captureMs: performance.now() - t0 };
      }
      const blob = await resp.blob();
      if (blob.size > BLOB_VIDEO_MAX_BYTES) {
        return { frames: [], targetCount: 0, timedOut: 0, status: "too_large", captureMs: performance.now() - t0 };
      }
      objUrl = URL.createObjectURL(blob);
      tempVideo = document.createElement("video");
      tempVideo.muted = true;
      tempVideo.playsInline = true;
      tempVideo.preload = "auto";
      tempVideo.src = objUrl;

      const loaded = await waitForVideoEvent(tempVideo, "loadeddata", 4000);
      if (!loaded || !tempVideo.videoWidth || !tempVideo.videoHeight) {
        return { frames: [], targetCount: 0, timedOut: 0, status: "not_ready", captureMs: performance.now() - t0 };
      }

      const dur = tempVideo.duration;
      const canSeek = Number.isFinite(dur) && dur >= 0.4 && tempVideo.seekable && tempVideo.seekable.length > 0;
      if (!canSeek) {
        targetCount = 1;
        const { dataUrl, error } = await captureVideoFrameDataUrl(tempVideo);
        if (error) {
          status = error;
        } else if (dataUrl) {
          frames.push(dataUrl);
        } else {
          status = "not_ready";
        }
      } else {
        const fractions = sampleFractionsForDuration(dur);
        targetCount = fractions.length;
        const maxT = Math.max(0.1, dur - 0.1);
        for (const frac of fractions) {
          const target = Math.min(maxT, Math.max(0.05, dur * frac));
          if (Math.abs(tempVideo.currentTime - target) > 0.05) {
            tempVideo.currentTime = target;
            const seekOk = await waitForVideoEvent(tempVideo, "seeked", VIDEO_SEEK_TIMEOUT_MS);
            if (!seekOk) {
              timedOut += 1;
              consecutiveTimeouts += 1;
              if (frames.length === 0 || consecutiveTimeouts >= 2) break;
              continue;
            }
          }
          consecutiveTimeouts = 0;
          const { dataUrl, error } = await captureVideoFrameDataUrl(tempVideo);
          if (error) {
            status = error;
            break;
          }
          if (dataUrl && dataUrl !== prevDataUrl) {
            frames.push(dataUrl);
            prevDataUrl = dataUrl;
          }
        }
        if (status === "ok") {
          if (frames.length === 0) {
            status = timedOut > 0 ? "seek_timeout" : "not_ready";
          } else if (timedOut > 0 || frames.length < targetCount) {
            status = "partial";
          }
        }
      }
    } catch {
      return { frames: [], targetCount: 0, timedOut: 0, status: "cors", captureMs: performance.now() - t0 };
    } finally {
      clearTimeout(blobTimer);
      if (tempVideo) {
        try {
          tempVideo.pause();
          tempVideo.removeAttribute("src");
          tempVideo.load();
        } catch {
          // ignore cleanup error
        }
      }
      if (objUrl) {
        URL.revokeObjectURL(objUrl);
      }
    }

    return { frames, targetCount, timedOut, status, captureMs: performance.now() - t0 };
  }

  async function captureVideoFrames(video, force = false) {
    const t0 = performance.now();
    // Never interrupt an active on-screen video — that causes playback stutter
    if (!force && !isOffscreenOrUnstarted(video)) {
      return { frames: [], targetCount: 0, timedOut: 0, status: "playing_skip", captureMs: performance.now() - t0 };
    }

    // Fast path: sample direct MP4 / GIF videos off-DOM without touching the live <video>.
    const directSrc = video.currentSrc || video.getAttribute("src") || "";
    if (directSrc.startsWith("https://video.twimg.com/")) {
      const blobRes = await captureViaBlobVideo(directSrc, t0);
      if (blobRes.frames.length > 0) return blobRes;
    }

    if (video.readyState < 2) {
      if (!force) {
        return { frames: [], targetCount: 0, timedOut: 0, status: "await_ready", captureMs: performance.now() - t0 };
      }
      await waitForVideoEvent(video, "loadeddata", 3000);
    }
    if (!video.videoWidth || !video.videoHeight) {
      return { frames: [], targetCount: 0, timedOut: 0, status: "not_ready", captureMs: performance.now() - t0 };
    }
    if (!force && !video.paused) {
      return { frames: [], targetCount: 0, timedOut: 0, status: "playing_skip", captureMs: performance.now() - t0 };
    }

    const origTime = video.currentTime;
    const frames = [];
    let status = "ok";
    let didSeek = false;
    let targetCount = 0;
    let timedOut = 0;
    let prevDataUrl = null;
    let consecutiveTimeouts = 0;

    try {
      video.dataset.dr2gSampling = "1";
      const dur = video.duration;
      const canSeek = Number.isFinite(dur) && dur >= 0.4 && video.seekable && video.seekable.length > 0;
      if (!canSeek) {
        targetCount = 1;
        const { dataUrl, error } = await captureVideoFrameDataUrl(video);
        if (error) {
          status = error;
        } else if (dataUrl) {
          frames.push(dataUrl);
        } else {
          status = "not_ready";
        }
      } else {
        const fractions = sampleFractionsForDuration(dur);
        targetCount = fractions.length;
        didSeek = true;
        const maxT = Math.max(0.1, dur - 0.1);
        for (const frac of fractions) {
          if (!force && !video.paused) {
            status = "playing_skip";
            frames.length = 0;
            break;
          }
          const target = Math.min(maxT, Math.max(0.05, dur * frac));
          if (Math.abs(video.currentTime - target) > 0.05) {
            video.currentTime = target;
            const seekOk = await waitForVideoEvent(video, "seeked", VIDEO_SEEK_TIMEOUT_MS);
            if (!seekOk) {
              timedOut += 1;
              consecutiveTimeouts += 1;
              // Abort fast if the first seek or 2 consecutive seeks stall so we don't block the queue
              if (frames.length === 0 || consecutiveTimeouts >= 2) {
                break;
              }
              continue;
            }
          }
          if (!force && !video.paused) {
            status = "playing_skip";
            frames.length = 0;
            break;
          }
          consecutiveTimeouts = 0;
          const { dataUrl, error } = await captureVideoFrameDataUrl(video);
          if (error) {
            status = error;
            break;
          }
          if (dataUrl && dataUrl !== prevDataUrl) {
            frames.push(dataUrl);
            prevDataUrl = dataUrl;
          }
          await new Promise((r) => setTimeout(r, hasOtherActiveVideoOnScreen(video) ? 60 : 16));
        }
        if (status === "ok") {
          if (frames.length === 0) {
            status = timedOut > 0 ? "seek_timeout" : "not_ready";
          } else if (timedOut > 0 || frames.length < targetCount) {
            status = "partial";
          }
        }
      }
    } finally {
      if (didSeek && video.paused) {
        try {
          const restoreTime =
            origTime < 0.1
              ? video.buffered && video.buffered.length
                ? Math.min(0.1, video.buffered.start(0))
                : 0
              : origTime;
          video.currentTime = restoreTime;
          await waitForVideoEvent(video, "seeked", 500);
        } catch {
          // ignore restore error
        }
      }
      delete video.dataset.dr2gSampling;
    }

    return { frames, targetCount, timedOut, status, captureMs: performance.now() - t0 };
  }

  function applyFrameStatsToMatching(mediaKey, stats) {
    for (const el of trackedEls) {
      const st = tracked.get(el);
      if (!isTrackedLive(el, st)) continue;
      if (st && st.mediaKey === mediaKey) {
        st.frameStats = stats;
        applyVisualState(el);
      }
    }
  }

  function sendFrameBatch(mediaKey, cap, tTotal0) {
    return new Promise((resolve) => {
      if (!chrome.runtime || !chrome.runtime.id) {
        resolve();
        return;
      }
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve();
      };
      const tSrv0 = performance.now();
      const timer = setTimeout(() => {
        if (settled) return;
        const serverMs = performance.now() - tSrv0;
        const totalMs = performance.now() - tTotal0;
        const stats = {
          maxScore: null,
          count: 0,
          targetCount: cap.targetCount || 0,
          timedOut: cap.timedOut || 0,
          captureMs: cap.captureMs,
          serverMs,
          totalMs,
          status: "engine_timeout",
          retrying: false,
        };
        applyFrameStatsToMatching(mediaKey, stats);
        done();
      }, 25000);
      const items = cap.frames.map((dataUrl, idx) => ({
        id: `f${idx}`,
        image_b64: dataUrl,
        media_key: `${mediaKey}#frame${idx}`,
        is_frame: true,
      }));

      chrome.runtime.sendMessage(
        {
          type: "CLASSIFY_BATCH",
          items,
        },
        (resp) => {
          if (settled) return;
          const serverMs = performance.now() - tSrv0;
          const totalMs = performance.now() - tTotal0;
          const lastErr = chrome.runtime.lastError;
          if (!lastErr && resp && resp.ok && resp.data && Array.isArray(resp.data.results)) {
            updateActiveBackendFromResp(resp);
            if (resp.activeModel) {
              syncActiveModel(resp.activeModel, true);
            }
            let maxScore = 0;
            let count = 0;
            const scores = [];
            for (const r of resp.data.results) {
              if (r && !r.error && typeof r.score === "number") {
                maxScore = Math.max(maxScore, r.score);
                scores.push(r.score);
                count += 1;
              }
            }
            if (count > 0) {
              const stats = {
                maxScore,
                scores,
                count,
                targetCount: cap.targetCount || count,
                timedOut: cap.timedOut || 0,
                captureMs: cap.captureMs,
                serverMs,
                totalMs,
                status: cap.status === "partial" ? "partial" : "ok",
                retrying: false,
              };
              lruSet(frameResultCache, mediaKey, stats);
              applyFrameStatsToMatching(mediaKey, stats);
              console.debug(
                `[danganguard] pre-sampled frames=${count}/${stats.targetCount} timedOut=${stats.timedOut} max=${maxScore.toFixed(4)} capture=${cap.captureMs.toFixed(1)}ms server=${serverMs.toFixed(1)}ms total=${totalMs.toFixed(1)}ms`
              );
              done();
              return;
            }
          }
          const isOffline = !!(resp && (resp.offline || resp.engineStatus === SERVER_OFF_STATUS));
          const stats = {
            maxScore: null,
            count: 0,
            targetCount: cap.targetCount || 0,
            timedOut: cap.timedOut || 0,
            captureMs: cap.captureMs,
            serverMs,
            totalMs,
            status: isOffline ? "server_off" : "server_error",
            retrying: false,
          };
          if (!isOffline) {
            lruSet(frameResultCache, mediaKey, stats);
          }
          applyFrameStatsToMatching(mediaKey, stats);
          done();
        }
      );
    });
  }

  function refreshMatchingMediaKey(mediaKey) {
    for (const el of trackedEls) {
      const elSt = tracked.get(el);
      if (!isTrackedLive(el, elSt)) continue;
      if (elSt && elSt.mediaKey === mediaKey) applyVisualState(el);
    }
  }

  function popNextFrameQueueEntry() {
    const vh = window.innerHeight || 900;
    const mid = vh / 2;
    let bestIdx = -1;
    let bestScore = Infinity;
    for (let i = frameQueue.length - 1; i >= 0; i--) {
      const entry = frameQueue[i];
      if (!entry) {
        frameQueue.splice(i, 1);
        if (bestIdx > i) bestIdx--;
        continue;
      }
      const st = entry.img ? tracked.get(entry.img) : null;
      if (!entry.img || !isTrackedLive(entry.img, st)) {
        frameQueue.splice(i, 1);
        if (bestIdx > i) bestIdx--;
        frameInflightKeys.delete(entry.mediaKey);
        refreshMatchingMediaKey(entry.mediaKey);
        continue;
      }
      if (entry.force) {
        bestIdx = i;
        bestScore = -Infinity;
        continue;
      }
      const container = resolveVideoContainer(entry.img, st);
      const anchor = container || entry.img;
      const r = anchor.getBoundingClientRect();
      if (r.width > 0 && r.height > 0 && (r.bottom < -300 || r.top > vh + 2000)) {
        frameQueue.splice(i, 1);
        if (bestIdx > i) bestIdx--;
        frameInflightKeys.delete(entry.mediaKey);
        refreshMatchingMediaKey(entry.mediaKey);
        continue;
      }
      const center = (r.top + r.bottom) / 2;
      const inView = r.width > 0 && r.height > 0 && r.top < vh && r.bottom > 0;
      const score = (inView ? 0 : 10000) + Math.abs(center - mid);
      if (score < bestScore) {
        bestScore = score;
        bestIdx = i;
      }
    }
    if (bestIdx < 0) return null;
    return frameQueue.splice(bestIdx, 1)[0];
  }

  function bindReadyRetry(video, img, mediaKey) {
    if (!video || deferredVideoRetryBound.has(video)) return;
    deferredVideoRetryBound.add(video);
    const onReady = () => {
      video.removeEventListener("loadeddata", onReady);
      video.removeEventListener("canplay", onReady);
      deferredVideoRetryBound.delete(video);
      clearAwaitVideoReady(mediaKey);
      const curSt = tracked.get(img);
      if (
        isTrackedLive(img, curSt) &&
        !frameResultCache.has(mediaKey) &&
        !frameInflightKeys.has(mediaKey)
      ) {
        if (!maybeCheckVideoFrames(img)) refreshMatchingMediaKey(mediaKey);
      } else {
        refreshMatchingMediaKey(mediaKey);
      }
    };
    video.addEventListener("loadeddata", onReady, { once: true });
    video.addEventListener("canplay", onReady, { once: true });
  }

  async function drainFrameQueue() {
    if (frameWorkerRunning) return;
    frameWorkerRunning = true;
    try {
      while (frameQueue.length > 0) {
        if (!settings.enabled || !settings.multiFrameVideo) {
          for (const pending of frameQueue) {
            frameInflightKeys.delete(pending.mediaKey);
            refreshMatchingMediaKey(pending.mediaKey);
          }
          frameQueue.length = 0;
          break;
        }
        const entry = popNextFrameQueueEntry();
        if (!entry) continue;
        const { img, mediaKey } = entry;
        const st = img ? tracked.get(img) : null;
        if (!img || !isTrackedLive(img, st)) {
          frameInflightKeys.delete(mediaKey);
          refreshMatchingMediaKey(mediaKey);
          continue;
        }
        if (!st || st.kind !== "video_thumb" || !st.hasResult || st.score >= getActiveThreshold()) {
          frameInflightKeys.delete(mediaKey);
          refreshMatchingMediaKey(mediaKey);
          continue;
        }
        if (frameResultCache.has(mediaKey)) {
          frameInflightKeys.delete(mediaKey);
          st.frameStats = frameResultCache.get(mediaKey);
          refreshMatchingMediaKey(mediaKey);
          continue;
        }
        const container = resolveVideoContainer(img, st);
        const video = container ? container.querySelector("video") : null;
        if (!video) {
          frameInflightKeys.delete(mediaKey);
          refreshMatchingMediaKey(mediaKey);
          continue;
        }
        const tTotal0 = performance.now();
        let shouldRequeue = false;
        try {
          const cap = await captureVideoFrames(video, !!entry.force);
          if (!cap.frames.length) {
            if (cap.status === "await_ready" || (cap.status === "not_ready" && !entry.force && video.readyState < 2)) {
              bindReadyRetry(video, img, mediaKey);
              continue;
            }
            const isTransient = cap.status === "seek_timeout" || cap.status === "not_ready";
            const retries = frameRetryCounts.get(mediaKey) || 0;
            if (isTransient && retries < VIDEO_MAX_RETRIES) {
              lruSet(frameRetryCounts, mediaKey, retries + 1);
              shouldRequeue = true;
              const stats = {
                maxScore: null,
                count: 0,
                targetCount: cap.targetCount || 0,
                timedOut: cap.timedOut || 0,
                captureMs: cap.captureMs,
                serverMs: 0,
                totalMs: performance.now() - tTotal0,
                status: cap.status,
                retrying: true,
              };
              // Apply temporary unchecked blur while queued for retry (do not permanently cache)
              applyFrameStatsToMatching(mediaKey, stats);
            } else {
              const stats = {
                maxScore: null,
                count: 0,
                targetCount: cap.targetCount || 0,
                timedOut: cap.timedOut || 0,
                captureMs: cap.captureMs,
                serverMs: 0,
                totalMs: performance.now() - tTotal0,
                status: cap.status,
                retrying: false,
              };
              const rect = video.getBoundingClientRect();
              const isOffscreen = rect.top > window.innerHeight + 50 || rect.bottom < -50;
              const deferCache = cap.status === "not_ready" && isOffscreen && video.readyState < 2;
              if (!deferCache) {
                lruSet(frameResultCache, mediaKey, stats);
              } else if (!deferredVideoRetryBound.has(video)) {
                deferredVideoRetryBound.add(video);
                video.addEventListener(
                  "loadeddata",
                  () => {
                    deferredVideoRetryBound.delete(video);
                    const curSt = tracked.get(img);
                    if (
                      isTrackedLive(img, curSt) &&
                      !frameResultCache.has(mediaKey) &&
                      !frameInflightKeys.has(mediaKey)
                    ) {
                      maybeCheckVideoFrames(img);
                    }
                  },
                  { once: true }
                );
              }
              applyFrameStatsToMatching(mediaKey, stats);
            }
          } else {
            await sendFrameBatch(mediaKey, cap, tTotal0);
          }
        } catch {
          const stats = {
            maxScore: null,
            count: 0,
            targetCount: 0,
            timedOut: 0,
            captureMs: performance.now() - tTotal0,
            serverMs: 0,
            totalMs: performance.now() - tTotal0,
            status: "not_ready",
            retrying: false,
          };
          lruSet(frameResultCache, mediaKey, stats);
          applyFrameStatsToMatching(mediaKey, stats);
        } finally {
          if (shouldRequeue) {
            frameQueue.push({ img, mediaKey });
          } else {
            frameInflightKeys.delete(mediaKey);
          }
          refreshMatchingMediaKey(mediaKey);
        }
        await yieldToBrowser();
      }
    } finally {
      frameWorkerRunning = false;
    }
  }

  function retrySingleVideo(img) {
    const st = tracked.get(img);
    if (!st || st.kind !== "video_thumb") return;
    frameResultCache.delete(st.mediaKey);
    frameRetryCounts.delete(st.mediaKey);
    frameInflightKeys.delete(st.mediaKey);
    clearAwaitVideoReady(st.mediaKey);
    frameAwaitTimedOutKeys.delete(st.mediaKey);
    st.frameStats = null;
    st.revealed = false;
    applyVisualState(img);
    if (!settings.enabled || !settings.multiFrameVideo || isTrustedEl(st)) return;
    const container = resolveVideoContainer(img, st);
    const video = container ? container.querySelector("video") : null;
    if (video && !video.paused) {
      video.pause();
    }
    frameInflightKeys.add(st.mediaKey);
    applyVisualState(img);
    frameQueue.push({ img, mediaKey: st.mediaKey, force: true });
    drainFrameQueue();
  }

  function maybeCheckVideoFrames(img) {
    if (!settings.enabled || !settings.multiFrameVideo) return false;
    const st = tracked.get(img);
    if (!st || st.kind !== "video_thumb" || !st.hasResult || isTrustedEl(st)) return false;
    // Thumbnail already blocked the video — no need to sample frames
    if (st.score >= getActiveThreshold()) return false;
    if (frameResultCache.has(st.mediaKey)) {
      st.frameStats = frameResultCache.get(st.mediaKey);
      applyVisualState(img);
      return true;
    }
    if (frameInflightKeys.has(st.mediaKey)) return false;

    const container = resolveVideoContainer(img, st);
    const video = container ? container.querySelector("video") : null;
    if (!video || !isOffscreenOrUnstarted(video)) return false;
    const directSrc = video.currentSrc || video.getAttribute("src") || "";
    const canUseDirectBlob = directSrc.startsWith("https://video.twimg.com/");
    if (!canUseDirectBlob && video.readyState < 2) {
      bindReadyRetry(video, img, st.mediaKey);
      const rect = video.getBoundingClientRect();
      const isOnScreen =
        rect.width > 0 &&
        rect.height > 0 &&
        rect.top <= window.innerHeight + 50 &&
        rect.bottom >= -50;
      if (
        isOnScreen &&
        settings.hideWhileScanning &&
        !st.revealed &&
        !frameAwaitTimedOutKeys.has(st.mediaKey) &&
        !frameAwaitReadyTimers.has(st.mediaKey)
      ) {
        const mediaKey = st.mediaKey;
        const timer = setTimeout(() => {
          frameAwaitReadyTimers.delete(mediaKey);
          if (frameAwaitTimedOutKeys.size >= MAX_CACHE_ENTRIES) {
            const oldest = frameAwaitTimedOutKeys.values().next().value;
            if (oldest !== undefined) frameAwaitTimedOutKeys.delete(oldest);
          }
          frameAwaitTimedOutKeys.add(mediaKey);
          refreshMatchingMediaKey(mediaKey);
        }, VIDEO_READY_WAIT_MS);
        frameAwaitReadyTimers.set(mediaKey, timer);
        applyVisualState(img);
        return true;
      }
      return false;
    }
    clearAwaitVideoReady(st.mediaKey);

    if (!chrome.runtime || !chrome.runtime.id) return false;
    frameInflightKeys.add(st.mediaKey);
    applyVisualState(img);
    frameQueue.push({ img, mediaKey: st.mediaKey });
    drainFrameQueue();
    return true;
  }

  function applyResultToEl(img, score, error = null, serverOff = false, timing = null) {
    const st = tracked.get(img);
    if (!st) return;
    if (error) {
      st.error = error;
      st.serverOff = !!serverOff;
      st.hasResult = false;
      st.ms = null;
      st.cached = false;
    } else {
      st.error = null;
      st.serverOff = false;
      st.score = score;
      st.hasResult = true;
      st.modelId = activeModelId;
      st.ms =
        timing && typeof timing.ms === "number" && Number.isFinite(timing.ms)
          ? timing.ms
          : null;
      st.cached = !!(timing && timing.cached);
    }
    let visualUpdated = false;
    if (!error && st.kind === "video_thumb" && settings.multiFrameVideo && !isTrustedEl(st)) {
      visualUpdated = maybeCheckVideoFrames(img);
    }
    if (!visualUpdated) {
      applyVisualState(img);
    }
  }

  let lastPruneAt = 0;
  function pruneDetachedTracked() {
    const now = performance.now();
    if (
      trackedEls.size < 120 &&
      keywordTrackedEls.size < 120 &&
      sidebarKeywordEls.size < 120 &&
      actionBarArticles.size < 120 &&
      now - lastPruneAt < 15000
    ) {
      return;
    }
    lastPruneAt = now;
    for (const el of Array.from(trackedEls)) {
      const st = tracked.get(el);
      if (!isTrackedLive(el, st)) {
        untrackElement(el);
      }
    }
    for (const article of Array.from(keywordTrackedEls)) {
      if (!article.isConnected) {
        keywordTracked.delete(article);
        keywordTrackedEls.delete(article);
      }
    }
    for (const item of Array.from(sidebarKeywordEls)) {
      if (!item.isConnected) {
        sidebarKeywordTracked.delete(item);
        sidebarKeywordEls.delete(item);
      }
    }
    for (const article of Array.from(actionBarArticles)) {
      if (!article.isConnected) {
        removeActionBarForArticle(article);
      }
    }
  }

  function flushQueue() {
    queueTimer = null;
    pruneDetachedTracked();
    if (!settings.enabled || queue.length === 0) return;

    const batch = queue.splice(0, 8);
    if (queue.length > 0) {
      queueTimer = setTimeout(flushQueue, 80);
    }

    const reqItems = batch.map((b) => ({
      id: b.id,
      url: b.url,
      media_key: b.mediaKey,
    }));

    if (!chrome.runtime || !chrome.runtime.id) {
      queue.length = 0;
      return;
    }

    chrome.runtime.sendMessage(
      {
        type: "CLASSIFY_BATCH",
        items: reqItems,
      },
      (resp) => {
        const lastErr = chrome.runtime.lastError;
        if (lastErr || !resp || !resp.ok || !resp.data || !Array.isArray(resp.data.results)) {
          const isOffline =
            !!lastErr || !!(resp && (resp.offline || resp.engineStatus === SERVER_OFF_STATUS));
          const msg = isOffline
            ? "engine offline"
            : lastErr
            ? lastErr.message
            : (resp && resp.error) || "server unavailable";
          for (const b of batch) {
            const set = inflightByMediaKey.get(b.mediaKey);
            if (set) {
              for (const el of set) {
                const cur = tracked.get(el);
                if (!cur || cur.mediaKey !== b.mediaKey) continue;
                applyResultToEl(el, 0, msg, isOffline);
              }
              inflightByMediaKey.delete(b.mediaKey);
            }
          }
          return;
        }

        updateActiveBackendFromResp(resp);
        if (resp.activeModel) {
          syncActiveModel(resp.activeModel, true);
        }
        if (isDownloadToastActive && isDownloadToastActive()) {
          renderDownloadToast({
            phase: "ready",
            modelId: resp.activeModel || activeModelId,
            percent: 100,
          });
        }

        const byId = new Map(resp.data.results.map((r) => [String(r.id), r]));
        for (const b of batch) {
          const r = byId.get(String(b.id));
          const set = inflightByMediaKey.get(b.mediaKey);
          if (!r || r.error) {
            const errMsg = (r && r.error) || "no result";
            if (set) {
              for (const el of set) {
                const cur = tracked.get(el);
                if (!cur || cur.mediaKey !== b.mediaKey) continue;
                applyResultToEl(el, 0, errMsg);
              }
              inflightByMediaKey.delete(b.mediaKey);
            }
            continue;
          }
          const score = Number(r.score);
          const timing = {
            ms: typeof r.ms === "number" && Number.isFinite(r.ms) ? Number(r.ms) : null,
            cached: !!r.cached,
          };
          lruSet(resultCache, b.mediaKey, { score, ...timing });
          if (set) {
            for (const el of set) {
              const cur = tracked.get(el);
              if (!cur || cur.mediaKey !== b.mediaKey) continue;
              applyResultToEl(el, score, null, false, timing);
            }
            inflightByMediaKey.delete(b.mediaKey);
          }
        }
      }
    );
  }

  function enqueueImage(img, url, mediaKey) {
    let set = inflightByMediaKey.get(mediaKey);
    if (set) {
      set.add(img);
      return;
    }
    set = new Set([img]);
    inflightByMediaKey.set(mediaKey, set);
    queue.push({ id: String(nextReqId++), url, mediaKey });
    if (!queueTimer) {
      queueTimer = setTimeout(flushQueue, 100);
    }
  }

  function processImage(img) {
    if (!settings.enabled) return;
    if (!(img instanceof HTMLImageElement)) return;
    if (isInsideKeywordBlockedTweet(img)) return;

    const kind = classifyKind(img);
    if (!kind) return;

    const url = img.currentSrc || img.getAttribute("src") || "";
    const mediaKey = mediaKeyFromUrl(url);
    const container = kind === "video_thumb" ? findVideoContainer(img) : null;
    let inheritedRevealed = false;

    if (container) {
      const owner = videoContainerOwner.get(container);
      if (owner && owner !== img && tracked.has(owner) && trackedEls.has(owner)) {
        const ownerSt = tracked.get(owner);
        if (owner instanceof HTMLImageElement && owner.isConnected) {
          return;
        }
        if (ownerSt && ownerSt.mediaKey === mediaKey && ownerSt.revealed) {
          inheritedRevealed = true;
        }
        untrackElement(owner);
      }
    }

    let st = tracked.get(img);
    if (st && st.mediaKey === mediaKey && (st.hasResult || inflightByMediaKey.has(mediaKey) || isTrustedEl(st))) {
      if (!st.handle) st.handle = extractTweetHandle(img);
      if (container) {
        st.lastVideoContainer = container;
        videoContainerOwner.set(container, img);
      }
      if (!(settings.multiFrameVideo && !isTrustedEl(st) && maybeCheckVideoFrames(img))) {
        applyVisualState(img);
      }
      return;
    }

    if (st && st.mediaKey !== mediaKey) {
      detachInflight(img, st.mediaKey);
      if (st.lockedContainers) {
        for (const prev of st.lockedContainers) {
          if (prev !== container) {
            unlockContainer(prev);
            st.lockedContainers.delete(prev);
          }
        }
      }
    }
    if (st && st.lastVideoContainer && st.lastVideoContainer !== container && videoContainerOwner.get(st.lastVideoContainer) === img) {
      videoContainerOwner.delete(st.lastVideoContainer);
    }

    st = {
      mediaKey,
      url,
      kind,
      handle: extractTweetHandle(img),
      controls: st ? st.controls : null,
      badge: st ? st.badge : null,
      subrow: st ? st.subrow : null,
      retryBtn: st ? st.retryBtn : null,
      trustBtn: st ? st.trustBtn : null,
      reportFpBtn: st ? st.reportFpBtn : null,
      reportFnBtn: st ? st.reportFnBtn : null,
      lockedContainers: st ? st.lockedContainers : null,
      indexedScope: st ? st.indexedScope : null,
      indexedArticle: st ? st.indexedArticle : null,
      lastVideoContainer: container || null,
      revealed: inheritedRevealed,
      hasResult: false,
      score: 0,
      ms: null,
      cached: false,
      error: null,
      serverOff: false,
    };
    tracked.set(img, st);
    trackedEls.add(img);
    indexTrackedElement(img, st);
    if (container) {
      videoContainerOwner.set(container, img);
    }

    if (isTrustedEl(st)) {
      applyVisualState(img);
      return;
    }

    if (resultCache.has(mediaKey)) {
      const cached = resultCache.get(mediaKey);
      applyResultToEl(img, cached.score, null, false, cached);
      return;
    }

    applyVisualState(img);
    enqueueImage(img, url, mediaKey);
  }

  function isAllowedPosterUrl(rawUrl) {
    if (!rawUrl || rawUrl.startsWith("data:") || rawUrl.startsWith("blob:")) return false;
    let parsed;
    try {
      parsed = new URL(rawUrl, location.href);
    } catch {
      return false;
    }
    if (parsed.hostname !== "pbs.twimg.com") return false;
    if (EXCLUDED_PATH_RE.test(parsed.pathname)) return false;
    return ALLOWED_PATH_RE.test(parsed.pathname);
  }

  function processVideoPoster(video) {
    if (!settings.enabled || (!settings.includeVideoThumbs && !settings.multiFrameVideo)) return;
    if (!(video instanceof HTMLVideoElement)) return;
    if (isInsideKeywordBlockedTweet(video)) return;
    const poster = video.getAttribute("poster") || video.poster || "";
    if (!isAllowedPosterUrl(poster)) return;

    const container = findVideoContainer(video);
    const mediaKey = mediaKeyFromUrl(poster);
    let inheritedRevealed = false;
    // Skip if this video container already has a tracked thumbnail <img> / owner
    if (container) {
      const owner = videoContainerOwner.get(container);
      if (owner && owner !== video && tracked.has(owner) && trackedEls.has(owner)) {
        const ownerSt = tracked.get(owner);
        const ownerHasLiveControls = !!(ownerSt && ownerSt.controls && ownerSt.controls.isConnected);
        if (owner.isConnected || (owner instanceof HTMLImageElement && ownerHasLiveControls)) {
          return;
        }
        if (ownerSt && ownerSt.mediaKey === mediaKey && ownerSt.revealed) {
          inheritedRevealed = true;
        }
        untrackElement(owner);
      }
      const existingImgs = container.querySelectorAll("img");
      for (const im of existingImgs) {
        const imSt = tracked.get(im);
        if (imSt && imSt.kind === "video_thumb") return;
      }
    }

    let st = tracked.get(video);
    if (st && st.mediaKey === mediaKey && (st.hasResult || inflightByMediaKey.has(mediaKey) || isTrustedEl(st))) {
      if (!st.handle) st.handle = extractTweetHandle(video);
      if (container) {
        st.lastVideoContainer = container;
        videoContainerOwner.set(container, video);
      }
      if (!(settings.multiFrameVideo && !isTrustedEl(st) && maybeCheckVideoFrames(video))) {
        applyVisualState(video);
      }
      return;
    }

    if (st && st.mediaKey !== mediaKey) {
      detachInflight(video, st.mediaKey);
      if (st.lockedContainers) {
        for (const prev of st.lockedContainers) {
          if (prev !== container) {
            unlockContainer(prev);
            st.lockedContainers.delete(prev);
          }
        }
      }
    }
    st = {
      mediaKey,
      url: poster,
      kind: "video_thumb",
      handle: extractTweetHandle(video),
      controls: st ? st.controls : null,
      badge: st ? st.badge : null,
      subrow: st ? st.subrow : null,
      retryBtn: st ? st.retryBtn : null,
      trustBtn: st ? st.trustBtn : null,
      reportFpBtn: st ? st.reportFpBtn : null,
      reportFnBtn: st ? st.reportFnBtn : null,
      lockedContainers: st ? st.lockedContainers : null,
      indexedScope: st ? st.indexedScope : null,
      indexedArticle: st ? st.indexedArticle : null,
      lastVideoContainer: container || null,
      revealed: inheritedRevealed,
      hasResult: false,
      score: 0,
      ms: null,
      cached: false,
      error: null,
      serverOff: false,
    };
    tracked.set(video, st);
    trackedEls.add(video);
    indexTrackedElement(video, st);
    if (container) {
      videoContainerOwner.set(container, video);
    }

    if (isTrustedEl(st)) {
      applyVisualState(video);
      return;
    }

    if (resultCache.has(mediaKey)) {
      const cached = resultCache.get(mediaKey);
      applyResultToEl(video, cached.score, null, false, cached);
      return;
    }

    applyVisualState(video);
    enqueueImage(video, poster, mediaKey);
  }

  function scanRoot(root) {
    if (!settings.enabled || !root) return;
    // First run instant keyword filtering on tweets so matched posts blur immediately and skip visual detection.
    if (root instanceof Element) {
      const parentArticle = root.closest('article, [data-testid="tweet"]');
      if (parentArticle) {
        evaluateTweetKeywords(parentArticle);
        syncActionBarForArticle(parentArticle);
      }
      const articles = root.querySelectorAll('article, [data-testid="tweet"]');
      for (const article of articles) {
        evaluateTweetKeywords(article);
        const existingSlot = actionBarSlots.get(article);
        if (!existingSlot || !existingSlot.slot || !existingSlot.slot.isConnected) {
          syncActionBarForArticle(article);
        }
      }
      const parentSide = root.closest(SIDEBAR_ITEM_SELECTOR);
      if (parentSide) evaluateSidebarKeywordItem(parentSide);
      const sideItems = root.querySelectorAll(SIDEBAR_ITEM_SELECTOR);
      for (const item of sideItems) {
        evaluateSidebarKeywordItem(item);
      }
      evaluateProfileHeader(root);
    }
    // Scan images inside any <article> (covers new Tailwind DOM, replies, quote tweets)
    // plus legacy data-testid containers, Explore / Today's News / sidebar, Media grids, and profile banners
    const imgQuery = settings.includeProfileIcons
      ? 'article img, [data-testid="tweet"] img, [data-testid="tweetPhoto"] img, a[aria-label="Image"][data-engagement-action="media"] img, a[href^="/i/trending/"] img, div[role="link"][data-href^="/i/trending/"] img, div[role="link"][data-href^="/search"] img, div[role="link"][data-href*="/status/"] img, a[href*="/status/"] img, a[href$="/header_photo"] img, div[role="dialog"] img, aside img, .x-avatar img, [data-testid="Tweet-User-Avatar"] img, [data-post-avatar="true"] img, img[alt="Video thumbnail"], img[alt="Card image"]'
      : 'article img, [data-testid="tweet"] img, [data-testid="tweetPhoto"] img, a[aria-label="Image"][data-engagement-action="media"] img, a[href^="/i/trending/"] img, div[role="link"][data-href^="/i/trending/"] img, div[role="link"][data-href^="/search"] img, div[role="link"][data-href*="/status/"] img, a[href*="/status/"] img, a[href$="/header_photo"] img, div[role="dialog"] img, aside img, img[alt="Video thumbnail"], img[alt="Card image"]';
    const imgs = root instanceof HTMLImageElement ? [root] : root.querySelectorAll(imgQuery);

    for (const img of imgs) {
      io.observe(img);
      // Immediately evaluate images already close to or inside the viewport
      const rect = img.getBoundingClientRect();
      if (rect.width > 0 && rect.top < window.innerHeight + 600 && rect.bottom > -200) {
        processImage(img);
      }
    }

    // Also scan poster-only <video poster="https://pbs.twimg.com/..."> (e.g. quote tweets without <img>)
    const videos =
      root instanceof HTMLVideoElement
        ? [root]
        : root.querySelectorAll("article video[poster], [data-testid='tweet'] video[poster], video[poster]");
    for (const video of videos) {
      const container = findVideoContainer(video);
      if (container) {
        const owner = videoContainerOwner.get(container);
        if (owner && owner !== video && tracked.has(owner) && trackedEls.has(owner)) {
          continue;
        }
        let hasTrackedImg = false;
        for (const im of container.querySelectorAll("img")) {
          const imSt = tracked.get(im);
          if (imSt && imSt.kind === "video_thumb") {
            hasTrackedImg = true;
            break;
          }
        }
        if (hasTrackedImg) continue;
      }
      io.observe(video);
      const rect = video.getBoundingClientRect();
      if (rect.width > 0 && rect.top < window.innerHeight + 600 && rect.bottom > -200) {
        processVideoPoster(video);
      }
    }
  }

  function refreshAllTracked() {
    for (const img of Array.from(trackedEls)) {
      const st = tracked.get(img);
      if (!isTrackedLive(img, st)) {
        untrackElement(img);
        continue;
      }
      if (!(settings.multiFrameVideo && maybeCheckVideoFrames(img))) {
        applyVisualState(img);
      }
    }
    syncAllActionBars();
  }

  const io = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (entry.isIntersecting) {
          if (entry.target instanceof HTMLVideoElement) {
            processVideoPoster(entry.target);
          } else {
            processImage(entry.target);
          }
        }
      }
    },
    { rootMargin: "900px 0px" }
  );

  function isOwnUiNode(node) {
    if (!(node instanceof Element)) return false;
    return !!node.closest(
      ".dr2g-controls, .dr2g-tweet-controls, .dr2g-sidebar-controls, .dr2g-actionbar-slot, .dr2g-actionbar-popover, .dr2g-tooltip, .dr2g-toast, .dr2g-dl-toast"
    );
  }

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg && msg.type === "DOWNLOAD_PROGRESS" && msg.progress) {
      renderDownloadToast(msg.progress);
      sendResponse({ ok: true });
    }
    return false;
  });

  const pendingAddedNodes = new Set();
  let pendingScanRaf = 0;

  function flushAddedNodes() {
    pendingScanRaf = 0;
    if (!settings.enabled || pendingAddedNodes.size === 0) {
      pendingAddedNodes.clear();
      return;
    }
    const nodes = Array.from(pendingAddedNodes);
    pendingAddedNodes.clear();
    for (const node of nodes) {
      if (!node.isConnected) continue;
      const inArticle =
        node.tagName !== "ARTICLE" &&
        !node.matches('[data-testid="tweet"]') &&
        !!node.closest('article, [data-testid="tweet"]');
      const hasMediaOrText =
        node.tagName === "IMG" ||
        node.tagName === "VIDEO" ||
        node.matches(`${TWEET_TEXT_SELECTOR}, [data-testid="card.wrapper"]`) ||
        !!node.querySelector(`img, video, ${TWEET_TEXT_SELECTOR}, [data-testid="card.wrapper"]`);
      if (inArticle && !hasMediaOrText) continue;
      scanRoot(node);
      if (
        inArticle &&
        settings.blurTweetText &&
        (node.matches(TWEET_TEXT_SELECTOR) || !!node.querySelector(TWEET_TEXT_SELECTOR))
      ) {
        syncTweetTextBlurForEl(node);
      }
      if (node.tagName === "VIDEO" || node.querySelector("video")) {
        const wrapper = node.closest(VIDEO_CONTAINER_SELECTOR) || node.parentElement;
        if (wrapper) {
          const thumb =
            videoContainerOwner.get(wrapper) ||
            wrapper.querySelector(
              'img[alt="Video thumbnail"], img[src*="amplify_video_thumb"], img[src*="tweet_video_thumb"], img[src*="ext_tw_video_thumb"]'
            );
          if (thumb) {
            const r = thumb.getBoundingClientRect();
            const nearView = r.width > 0 && r.top < window.innerHeight + 1000 && r.bottom > -200;
            if (!nearView) {
              io.observe(thumb);
            } else if (!tracked.has(thumb)) {
              processImage(thumb);
            } else {
              if (!maybeCheckVideoFrames(thumb)) {
                applyVisualState(thumb);
              }
            }
          }
        }
      }
    }
  }

  const pendingActionBarArticles = new Set();
  let pendingActionBarRaf = 0;

  function flushActionBarArticles() {
    pendingActionBarRaf = 0;
    if (!settings.enabled || settings.useLegacyBadges || pendingActionBarArticles.size === 0) {
      pendingActionBarArticles.clear();
      return;
    }
    const articles = Array.from(pendingActionBarArticles);
    pendingActionBarArticles.clear();
    for (const article of articles) {
      if (article.isConnected) syncActionBarForArticle(article);
    }
  }

  const mo = new MutationObserver((mutations) => {
    if (!settings.enabled) return;
    for (const m of mutations) {
      if (m.type === "attributes" && m.target instanceof HTMLImageElement) {
        processImage(m.target);
        continue;
      }
      if (m.type === "attributes" && m.target instanceof HTMLVideoElement) {
        processVideoPoster(m.target);
        continue;
      }
      if (m.type === "childList" && m.removedNodes.length > 0 && (settings.includeVideoThumbs || settings.multiFrameVideo) && m.target instanceof Element && m.target.isConnected) {
        let removedNonOwn = false;
        for (const node of m.removedNodes) {
          if (node instanceof Element && !isOwnUiNode(node)) {
            removedNonOwn = true;
            break;
          }
        }
        if (removedNonOwn) {
          const videoContainer = m.target.closest(VIDEO_CONTAINER_SELECTOR);
          if (videoContainer && videoContainer.querySelector("video[poster]")) {
            const owner = videoContainerOwner.get(videoContainer);
            const hasLiveOwner = !!(
              owner &&
              tracked.has(owner) &&
              trackedEls.has(owner) &&
              isTrackedLive(owner, tracked.get(owner))
            );
            if (!hasLiveOwner) {
              pendingAddedNodes.add(videoContainer);
            }
          }
        }
      }
      if (m.type === "childList" && !settings.useLegacyBadges) {
        for (const node of m.removedNodes) {
          if (
            node instanceof Element &&
            (node.classList.contains("dr2g-actionbar-slot") ||
              (node.querySelector && node.querySelector(".dr2g-actionbar-slot")))
          ) {
            const parentArticle =
              m.target instanceof Element
                ? m.target.closest('article, [data-testid="tweet"]')
                : null;
            if (parentArticle) pendingActionBarArticles.add(parentArticle);
          }
        }
        if (m.target instanceof Element) {
          const parentArticle = m.target.closest('article, [data-testid="tweet"]');
          if (parentArticle && actionBarArticles.has(parentArticle)) {
            const entry = actionBarSlots.get(parentArticle);
            if (!entry || !entry.slot || !entry.slot.isConnected) {
              pendingActionBarArticles.add(parentArticle);
            }
          }
        }
      }
      for (const node of m.addedNodes) {
        if (node instanceof HTMLElement && !isOwnUiNode(node)) {
          pendingAddedNodes.add(node);
        }
      }
    }
    if (pendingAddedNodes.size > 0 && !pendingScanRaf) {
      pendingScanRaf = requestAnimationFrame(flushAddedNodes);
    }
    if (pendingActionBarArticles.size > 0 && !pendingActionBarRaf) {
      pendingActionBarRaf = requestAnimationFrame(flushActionBarArticles);
    }
  });

  function start() {
    if (!document.body) {
      document.addEventListener("DOMContentLoaded", () => start(), { once: true });
      return;
    }
    scanRoot(document.body);
    mo.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["src", "srcset", "poster"],
    });
  }

  chrome.storage.local.get({ ...DEFAULT_SETTINGS, [REPORT_STORAGE_KEY]: [] }, (stored) => {
    const { [REPORT_STORAGE_KEY]: storedReports, ...storedSettings } = stored;
    syncReportedMapFromReports(storedReports);
    const res =
      typeof DG.migrateSettings === "function"
        ? DG.migrateSettings(storedSettings)
        : { settings: { ...DEFAULT_SETTINGS, ...storedSettings }, migrated: false };
    settings = res.settings;
    if (res.migrated && typeof DG.getMigratedStoragePatch === "function") {
      chrome.storage.local.set(DG.getMigratedStoragePatch(settings));
    }
    rebuildTrustedHandleSet();
    rebuildKeywordMatcher();
    // Start observing immediately so hideWhileScanning blurs media right away during cold start.
    start();
    chrome.runtime.sendMessage({ type: "GET_ENGINE_STATUS", force: false }, (resp) => {
      void chrome.runtime.lastError;
      if (resp && resp.ok && resp.engine) {
        updateActiveBackendFromEngine(resp.engine);
        reconcileDownloadToastFromEngine(resp.engine);
        if (resp.engine.activeModel) {
          syncActiveModel(resp.engine.activeModel, true);
        }
      }
    });
  });

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local") return;
    let trustedChanged = false;
    let keywordChanged = false;
    let engineChanged = false;
    let mediaKindsChanged = false;
    if (changes[REPORT_STORAGE_KEY]) {
      syncReportedMapFromReports(changes[REPORT_STORAGE_KEY].newValue);
    }
    for (const [k, v] of Object.entries(changes)) {
      if (
        k === REPORT_STORAGE_KEY ||
        k === "dr2g_blocked_stats" ||
        k === "dr2g_donate_prompt_dismissed" ||
        k === "dr2g_pending_changelog_version"
      ) {
        continue;
      }
      settings[k] = v.newValue;
      if (k === "trustedHandles") trustedChanged = true;
      if (k === "keywordFilterEnabled" || k === "filterUsernames" || k === "useDr2CastPreset" || k === "useDr2JpPreset" || k === "customKeywords") {
        keywordChanged = true;
      }
      if (k === "browserModelPreference" || k === "useCompanionApp") engineChanged = true;
      if (
        k === "includeVideoThumbs" ||
        k === "includeCardImages" ||
        k === "includeProfileIcons" ||
        k === "multiFrameVideo"
      ) {
        mediaKindsChanged = true;
      }
    }
    if (mediaKindsChanged) {
      for (const el of Array.from(trackedEls)) {
        const st = tracked.get(el);
        if (!st) continue;
        const kindDisabled =
          (st.kind === "avatar" && !settings.includeProfileIcons) ||
          (st.kind === "card_img" && !settings.includeCardImages) ||
          (st.kind === "video_thumb" && !settings.includeVideoThumbs && !settings.multiFrameVideo);
        if (kindDisabled) {
          untrackElement(el);
        }
      }
    }
    if (trustedChanged) {
      rebuildTrustedHandleSet();
    }
    if (keywordChanged) {
      rebuildKeywordMatcher();
    }
    if (keywordChanged || trustedChanged || changes.enabled || changes.badgeVerbosity || changes.showTrustWhileHidden) {
      refreshAllKeywordTweets();
    }
    refreshAllTracked();
    if (settings.enabled && (trustedChanged || keywordChanged || changes.enabled || mediaKindsChanged)) {
      scanRoot(document.body);
    }
    if (engineChanged) {
      chrome.runtime.sendMessage({ type: "GET_ENGINE_STATUS", force: false }, (resp) => {
        void chrome.runtime.lastError;
        if (resp && resp.ok && resp.engine) {
          updateActiveBackendFromEngine(resp.engine);
          reconcileDownloadToastFromEngine(resp.engine);
          if (resp.engine.activeModel) {
            syncActiveModel(resp.engine.activeModel, true);
          }
        }
      });
    }
  });
})();
