(() => {
  const DG = globalThis.DG_CONFIG || {};
  const SERVER_OFF_STATUS = (DG.ENGINE_STATUS && DG.ENGINE_STATUS.SERVER_OFF) || "SERVER_OFF";

  let activeTooltipTarget = null;
  let tooltipEl = null;
  let activeToast = null;
  let activeToastTimer = null;
  let dlToastEl = null;
  let dlToastShown = false;
  let dlToastHideTimer = null;
  let resizeSyncTimer = null;
  const viewportChangeListeners = [];

  function setTooltip(el, text) {
    if (!el) return;
    if (text) el.setAttribute("data-tip", String(text));
    else el.removeAttribute("data-tip");
    el.removeAttribute("title");
  }

  function ensureTooltipEl() {
    if (tooltipEl && tooltipEl.isConnected) return tooltipEl;
    tooltipEl = document.createElement("div");
    tooltipEl.className = "dr2g-tooltip";
    tooltipEl.setAttribute("role", "tooltip");
    document.body.appendChild(tooltipEl);
    return tooltipEl;
  }

  function showTooltipFor(target) {
    const text = target && target.getAttribute("data-tip");
    if (!text) return;
    const tip = ensureTooltipEl();
    activeTooltipTarget = target;
    tip.textContent = text;
    tip.classList.add("dr2g-tooltip-open");
    const rect = target.getBoundingClientRect();
    const tipW = tip.offsetWidth;
    const tipH = tip.offsetHeight;
    const left = Math.max(8, Math.min(rect.left, window.innerWidth - tipW - 8));
    let top = rect.bottom + 8;
    if (top + tipH > window.innerHeight - 8) {
      top = Math.max(8, rect.top - tipH - 8);
    }
    tip.style.left = `${Math.round(left)}px`;
    tip.style.top = `${Math.round(top)}px`;
  }

  function hideTooltip() {
    activeTooltipTarget = null;
    if (tooltipEl) tooltipEl.classList.remove("dr2g-tooltip-open");
  }

  function getActiveTooltipTarget() {
    return activeTooltipTarget;
  }

  function tooltipTargetFromEvent(ev) {
    const t = ev.target;
    if (!(t instanceof Element)) return null;
    return t.closest(
      ".dr2g-badge[data-tip], .dr2g-subbtn[data-tip], .dr2g-actionbar-btn[data-tip]"
    );
  }

  function notifyViewportChange(kind) {
    for (const cb of viewportChangeListeners) {
      try {
        cb(kind);
      } catch {}
    }
  }

  function onViewportChange(cb) {
    if (typeof cb === "function") viewportChangeListeners.push(cb);
  }

  document.addEventListener("pointerover", (ev) => {
    const target = tooltipTargetFromEvent(ev);
    if (target && target !== activeTooltipTarget) showTooltipFor(target);
    else if (!target && activeTooltipTarget) hideTooltip();
  }, true);
  document.addEventListener("pointerout", (ev) => {
    const target = tooltipTargetFromEvent(ev);
    if (!target || target !== activeTooltipTarget) return;
    if (ev.relatedTarget instanceof Node && target.contains(ev.relatedTarget)) return;
    hideTooltip();
  }, true);
  document.addEventListener("focusin", (ev) => {
    const target = tooltipTargetFromEvent(ev);
    if (target && target.matches(":focus-visible")) showTooltipFor(target);
  });
  document.addEventListener("focusout", (ev) => {
    const target = tooltipTargetFromEvent(ev);
    if (target && target === activeTooltipTarget) hideTooltip();
  });
  document.addEventListener("click", hideTooltip, true);
  document.addEventListener("pointerdown", hideTooltip, true);
  document.documentElement.addEventListener("pointerleave", hideTooltip);
  window.addEventListener("blur", hideTooltip);
  window.addEventListener("scroll", () => {
    hideTooltip();
    notifyViewportChange("scroll");
  }, true);
  window.addEventListener("resize", () => {
    hideTooltip();
    notifyViewportChange("resize");
    if (resizeSyncTimer) clearTimeout(resizeSyncTimer);
    resizeSyncTimer = setTimeout(() => {
      resizeSyncTimer = null;
      notifyViewportChange("resize-settled");
    }, 150);
  });

  function showToast(message, isError = false) {
    if (activeToast && activeToast.parentElement) {
      activeToast.remove();
    }
    if (activeToastTimer) {
      clearTimeout(activeToastTimer);
      activeToastTimer = null;
    }
    const toast = document.createElement("div");
    toast.className = isError ? "dr2g-toast dr2g-toast-error" : "dr2g-toast";
    toast.setAttribute("role", isError ? "alert" : "status");
    toast.setAttribute("aria-live", isError ? "assertive" : "polite");
    toast.textContent = message;
    document.body.appendChild(toast);
    activeToast = toast;
    activeToastTimer = setTimeout(() => {
      if (toast.parentElement) toast.remove();
      if (activeToast === toast) activeToast = null;
      activeToastTimer = null;
    }, isError ? 3800 : 2500);
  }

  function ensureDownloadToastEl() {
    if (dlToastEl && dlToastEl.isConnected) return dlToastEl;
    const toast = document.createElement("div");
    toast.id = "dr2g-dl-toast";
    toast.className = "dr2g-dl-toast";
    toast.setAttribute("role", "status");
    toast.setAttribute("aria-live", "polite");

    const row = document.createElement("div");
    row.className = "dr2g-dl-toast-row";
    const label = document.createElement("span");
    label.className = "dr2g-dl-toast-label";
    row.appendChild(label);

    const track = document.createElement("div");
    track.className = "dr2g-dl-track";
    const fill = document.createElement("div");
    fill.className = "dr2g-dl-fill";
    track.appendChild(fill);

    toast.appendChild(row);
    toast.appendChild(track);
    document.body.appendChild(toast);
    dlToastEl = toast;
    return dlToastEl;
  }

  function renderDownloadToast(progress) {
    if (!progress || !progress.phase) return;
    if (dlToastHideTimer) {
      clearTimeout(dlToastHideTimer);
      dlToastHideTimer = null;
    }

    const phase = progress.phase;
    if (phase === "idle" || phase === "error") {
      if (dlToastEl && dlToastEl.parentElement) dlToastEl.remove();
      dlToastEl = null;
      dlToastShown = false;
      return;
    }
    if (phase === "ready") {
      if (!dlToastShown) return;
      if (dlToastEl && dlToastEl.isConnected) {
        const label = dlToastEl.querySelector(".dr2g-dl-toast-label");
        const fill = dlToastEl.querySelector(".dr2g-dl-fill");
        if (label) label.textContent = "Spoiler engine ready";
        if (fill) {
          fill.classList.remove("dr2g-dl-fill-indeterminate");
          fill.style.width = "100%";
        }
        dlToastHideTimer = setTimeout(() => {
          if (dlToastEl && dlToastEl.parentElement) dlToastEl.remove();
          dlToastEl = null;
          dlToastShown = false;
        }, 2200);
      } else {
        dlToastEl = null;
        dlToastShown = false;
      }
      return;
    }

    dlToastShown = true;
    const toast = ensureDownloadToastEl();
    const label = toast.querySelector(".dr2g-dl-toast-label");
    const fill = toast.querySelector(".dr2g-dl-fill");
    if (phase === "downloading") {
      const pct = Number.isFinite(progress.percent)
        ? Math.min(100, Math.max(0, Math.round(progress.percent)))
        : 0;
      if (label) label.textContent = `Downloading spoiler model… ${pct}%`;
      if (fill) {
        fill.classList.remove("dr2g-dl-fill-indeterminate");
        fill.style.width = `${pct}%`;
      }
    } else if (phase === "verifying") {
      if (label) label.textContent = "Verifying spoiler model…";
      if (fill) {
        fill.classList.remove("dr2g-dl-fill-indeterminate");
        fill.style.width = "100%";
      }
    } else if (phase === "initializing") {
      if (label) label.textContent = "Starting spoiler engine…";
      if (fill) {
        fill.classList.add("dr2g-dl-fill-indeterminate");
        fill.style.width = "100%";
      }
    }
  }

  function reconcileDownloadToastFromEngine(engine) {
    if (!engine) return;
    if (engine.downloadProgress) {
      renderDownloadToast(engine.downloadProgress);
      return;
    }
    const status = engine.status;
    if (
      status === (DG.ENGINE_STATUS && DG.ENGINE_STATUS.BROWSER_MODE) ||
      status === (DG.ENGINE_STATUS && DG.ENGINE_STATUS.LOCAL_SERVER)
    ) {
      renderDownloadToast({
        phase: "ready",
        modelId: engine.activeModel || null,
        percent: 100,
      });
    } else if (status === SERVER_OFF_STATUS) {
      renderDownloadToast({ phase: "error" });
    }
  }

  function isDownloadToastActive() {
    return !!(dlToastShown && dlToastEl);
  }

  globalThis.DG_UI = {
    setTooltip,
    showTooltipFor,
    hideTooltip,
    getActiveTooltipTarget,
    showToast,
    renderDownloadToast,
    reconcileDownloadToastFromEngine,
    isDownloadToastActive,
    onViewportChange,
  };
})();
