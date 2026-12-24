/**
 * Browser-injected live overlay for E2E acceptance recording (v2).
 * Self-contained DOM HUD — zero external dependencies:
 *   - Top-left persistent HUD (`R1 · S1 1/2 · A1`)
 *   - Top-center BDD scenario pill (`▶ It should ...`)
 *   - Top-right assertion toast (`✓ A1 ...` / `✕ A1 ...`, 2.5s)
 *   - Full-viewport red pulse border on assertion failure
 *   - Bottom-center async wait banner (shown when wait exceeds 800ms)
 *   - Smooth synthetic cursor, click ripple, key-combo badge, and live CSS privacy redaction masks
 */
export const OVERLAY_INIT_SCRIPT = (redactSelectors = []) => {
  const REDACT_LIST = Array.isArray(redactSelectors) ? redactSelectors : [];

  const ensureOverlay = () => {
    if (document.getElementById("__lumen_e2e_root__")) return;

    const style = document.createElement("style");
    style.id = "__lumen_e2e_style__";
    const redactCss = REDACT_LIST.length
      ? `${REDACT_LIST.join(", ")} { filter: none !important; color: transparent !important; background: #111318 !important; border-color: #111318 !important; text-shadow: none !important; box-shadow: 0 0 0 5px #111318 !important; border-radius: 3px !important; }
         ${REDACT_LIST.map((s) => `${s} *`).join(", ")} { visibility: hidden !important; }`
      : "";

    style.textContent = `
      ${redactCss}
      #__lumen_e2e_hud__ {
        position: fixed; top: 12px; left: 14px; z-index: 2147483647; pointer-events: none;
        background: rgba(15, 23, 42, 0.88); color: #cbd5e1;
        border: 1px solid rgba(148, 163, 184, 0.32); border-radius: 8px;
        padding: 4px 10px; font: 600 11.5px/1.35 ui-monospace, SFMono-Regular, Menlo, monospace;
        box-shadow: 0 4px 14px rgba(0,0,0,0.35); backdrop-filter: blur(6px);
        display: none; align-items: center; gap: 6px;
      }
      #__lumen_e2e_hud__ .hud-dot {
        width: 7px; height: 7px; border-radius: 999px; background: #38bdf8; display: inline-block;
      }
      #__lumen_e2e_pill__ {
        position: fixed; top: 12px; left: 50%; transform: translateX(-50%);
        z-index: 2147483647; pointer-events: none;
        background: rgba(15, 23, 42, 0.92); color: #f8fafc;
        border: 1px solid rgba(148, 163, 184, 0.35); border-radius: 999px;
        padding: 6px 15px; font: 500 13px/1.3 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
        box-shadow: 0 6px 20px rgba(0,0,0,0.38); backdrop-filter: blur(6px);
        display: none; align-items: center; gap: 8px; max-width: 62vw;
        white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
      }
      #__lumen_e2e_pill__::before { content: "▶"; color: #38bdf8; font-size: 10.5px; }
      #__lumen_e2e_toasts__ {
        position: fixed; top: 12px; right: 14px; z-index: 2147483647; pointer-events: none;
        display: flex; flex-direction: column; gap: 6px; align-items: flex-end; max-width: 340px;
      }
      .__lumen_toast__ {
        background: rgba(15, 23, 42, 0.94); color: #f1f5f9;
        border-radius: 9px; padding: 6px 11px;
        font: 500 12px/1.35 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
        box-shadow: 0 6px 18px rgba(0,0,0,0.42); display: flex; align-items: center; gap: 7px;
        border: 1px solid rgba(148, 163, 184, 0.3);
        animation: __lumen_slide_in__ 160ms ease-out;
      }
      .__lumen_toast__.pass { border-color: rgba(34, 197, 94, 0.65); }
      .__lumen_toast__.fail { border-color: rgba(239, 68, 68, 0.85); background: rgba(69, 10, 10, 0.93); }
      .__lumen_toast__ .t-badge {
        flex: none; width: 16px; height: 16px; border-radius: 999px;
        display: inline-flex; align-items: center; justify-content: center;
        font-size: 10px; font-weight: 700;
      }
      .__lumen_toast__.pass .t-badge { background: #22c55e; color: #052e16; }
      .__lumen_toast__.fail .t-badge { background: #ef4444; color: #450a0a; }
      #__lumen_e2e_flash__ {
        position: fixed; inset: 0; z-index: 2147483644; pointer-events: none;
        box-shadow: inset 0 0 0 4px rgba(239, 68, 68, 0.92), inset 0 0 32px rgba(239, 68, 68, 0.45);
        opacity: 0; transition: opacity 160ms ease-out;
      }
      #__lumen_e2e_wait__ {
        position: fixed; bottom: 16px; left: 50%; transform: translateX(-50%);
        z-index: 2147483647; pointer-events: none;
        background: rgba(15, 23, 42, 0.88); color: #bae6fd;
        border: 1px solid rgba(56, 189, 248, 0.35); border-radius: 999px;
        padding: 4px 13px; font: 500 12px/1.35 ui-monospace, SFMono-Regular, Menlo, monospace;
        display: none; box-shadow: 0 4px 14px rgba(0,0,0,0.35);
      }
      #__lumen_e2e_cursor__ {
        position: fixed; z-index: 2147483646; pointer-events: none;
        width: 15px; height: 15px; margin: -7.5px 0 0 -7.5px; border-radius: 999px;
        background: rgba(14, 165, 233, 0.92); border: 2px solid #ffffff;
        box-shadow: 0 0 0 4px rgba(56, 189, 248, 0.22), 0 2px 8px rgba(0,0,0,0.45);
        display: none; transition: left 70ms linear, top 70ms linear, transform 90ms ease-out;
      }
      #__lumen_e2e_key__ {
        position: fixed; bottom: 16px; right: 16px; z-index: 2147483647; pointer-events: none;
        background: rgba(15, 23, 42, 0.9); color: #e2e8f0;
        border: 1px solid rgba(148, 163, 184, 0.35); border-radius: 8px;
        padding: 4px 10px; font: 600 12px/1.4 ui-monospace, SFMono-Regular, Menlo, monospace;
        display: none; box-shadow: 0 4px 14px rgba(0,0,0,0.35);
      }
      .__lumen_ripple__ {
        position: fixed; z-index: 2147483645; pointer-events: none;
        width: 30px; height: 30px; margin: -15px 0 0 -15px; border-radius: 999px;
        border: 2.5px solid #38bdf8; background: rgba(56, 189, 248, 0.24);
        animation: __lumen_pop__ 480ms ease-out forwards;
      }
      @keyframes __lumen_pop__ {
        0% { transform: scale(0.35); opacity: 1; }
        100% { transform: scale(2.1); opacity: 0; }
      }
      @keyframes __lumen_slide_in__ {
        0% { transform: translateY(-6px); opacity: 0; }
        100% { transform: translateY(0); opacity: 1; }
      }
    `;
    (document.head || document.documentElement).appendChild(style);

    const root = document.createElement("div");
    root.id = "__lumen_e2e_root__";
    root.innerHTML = `
      <div id="__lumen_e2e_hud__"><span class="hud-dot"></span><span id="__lumen_e2e_hud_txt__"></span></div>
      <div id="__lumen_e2e_pill__"></div>
      <div id="__lumen_e2e_toasts__"></div>
      <div id="__lumen_e2e_flash__"></div>
      <div id="__lumen_e2e_wait__"></div>
      <div id="__lumen_e2e_cursor__"></div>
      <div id="__lumen_e2e_key__"></div>
    `;
    (document.body || document.documentElement).appendChild(root);

    const cursor = document.getElementById("__lumen_e2e_cursor__");
    const keyBadge = document.getElementById("__lumen_e2e_key__");
    let keyTimer = 0;

    window.addEventListener(
      "pointermove",
      (e) => {
        cursor.style.display = "block";
        cursor.style.left = `${e.clientX}px`;
        cursor.style.top = `${e.clientY}px`;
      },
      true,
    );

    window.addEventListener(
      "pointerdown",
      (e) => {
        cursor.style.display = "block";
        cursor.style.left = `${e.clientX}px`;
        cursor.style.top = `${e.clientY}px`;
        cursor.style.transform = "scale(0.74)";
        setTimeout(() => {
          cursor.style.transform = "scale(1)";
        }, 120);
        const r = document.createElement("div");
        r.className = "__lumen_ripple__";
        r.style.left = `${e.clientX}px`;
        r.style.top = `${e.clientY}px`;
        document.documentElement.appendChild(r);
        setTimeout(() => r.remove(), 500);
        window.__lumenRecordEvent__?.({
          type: "click",
          x: Math.round(e.clientX),
          y: Math.round(e.clientY),
        });
      },
      true,
    );

    window.addEventListener(
      "keydown",
      (e) => {
        const interesting =
          e.metaKey || e.ctrlKey || e.altKey || ["Enter", "Escape", "Tab"].includes(e.key);
        if (!interesting) return;
        const parts = [];
        if (e.ctrlKey) parts.push("Ctrl");
        if (e.metaKey) parts.push("Cmd");
        if (e.altKey) parts.push("Alt");
        if (e.shiftKey && parts.length) parts.push("Shift");
        if (!["Control", "Meta", "Alt", "Shift"].includes(e.key)) parts.push(e.key);
        if (!parts.length) return;
        keyBadge.textContent = parts.join("+");
        keyBadge.style.display = "block";
        clearTimeout(keyTimer);
        keyTimer = setTimeout(() => {
          keyBadge.style.display = "none";
        }, 900);
        window.__lumenRecordEvent__?.({
          type: "key",
          combo: parts.join("+"),
        });
      },
      true,
    );
  };

  window.__lumenOverlay__ = {
    setHud(text) {
      ensureOverlay();
      const el = document.getElementById("__lumen_e2e_hud__");
      const txt = document.getElementById("__lumen_e2e_hud_txt__");
      if (!el || !txt) return;
      if (!text) {
        el.style.display = "none";
        return;
      }
      txt.textContent = text;
      el.style.display = "inline-flex";
    },
    setPill(label) {
      ensureOverlay();
      const pill = document.getElementById("__lumen_e2e_pill__");
      if (!pill) return;
      if (!label) {
        pill.style.display = "none";
        return;
      }
      pill.textContent = label;
      pill.style.display = "inline-flex";
    },
    setWait(label) {
      ensureOverlay();
      const w = document.getElementById("__lumen_e2e_wait__");
      if (!w) return;
      if (!label) {
        w.style.display = "none";
        return;
      }
      w.textContent = `⏳ ${label}`;
      w.style.display = "block";
    },
    toastAssertion({ id, fact, passed }) {
      ensureOverlay();
      const wrap = document.getElementById("__lumen_e2e_toasts__");
      if (!wrap) return;
      const item = document.createElement("div");
      item.className = `__lumen_toast__ ${passed ? "pass" : "fail"}`;
      const badge = document.createElement("span");
      badge.className = "t-badge";
      badge.textContent = passed ? "✓" : "✕";
      const label = document.createElement("span");
      const shortFact = String(fact || id).slice(0, 68);
      label.textContent = `${id} · ${shortFact}`;
      item.appendChild(badge);
      item.appendChild(label);
      wrap.appendChild(item);
      setTimeout(() => {
        item.remove();
      }, 2500);

      if (!passed) {
        const flash = document.getElementById("__lumen_e2e_flash__");
        if (flash) {
          flash.style.opacity = "1";
          setTimeout(() => {
            flash.style.opacity = "0";
          }, 1150);
        }
      }
    },
  };

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", ensureOverlay, { once: true });
  } else {
    ensureOverlay();
  }
};
