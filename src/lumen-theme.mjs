/**
 * Shared Lumen Design System 2 tokens & dual-theme shell helpers (`lumen-theme.mjs`).
 *
 * Self-contained inline CSS custom properties matching Lumen Design System 2 verbatim:
 *   - Light "Atelier" (default): warm parchment `#f7f6f2`, terracotta `#9f4f24`, blue `#2563bb`
 *   - Dark  "Vault":             near-black `#0a0e16`, deep blue `#3b82f6`, cyan `#06b6d4`
 *   - Quiet-utility ethos: 1px hairline borders, no gradients/blur/glow/emoji,
 *     restrained motion (tint/opacity/underline only), tabular monospace counts/timecodes.
 */

export const LUMEN_NO_FLASH_SCRIPT = `<script>(function(){try{var t=localStorage.getItem('lumen-theme')||localStorage.getItem('ovp-theme');if(!t)t=matchMedia('(prefers-color-scheme: dark)').matches?'dark':'light';document.documentElement.setAttribute('data-theme',t);}catch(e){document.documentElement.setAttribute('data-theme','light');}})();</script>`;

export const LUMEN_SUN_ICON = `<svg class="lm-icon-sun" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"/></svg>`;

export const LUMEN_MOON_ICON = `<svg class="lm-icon-moon" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg>`;

export const LUMEN_THEME_TOGGLE_BUTTON = `<button type="button" class="lm-theme-btn" id="lumenThemeToggle" title="Switch Atelier light / Vault dark theme" aria-label="Toggle theme">${LUMEN_SUN_ICON}${LUMEN_MOON_ICON}</button>`;

export const LUMEN_THEME_TOGGLE_JS = `(function(){var btn=document.getElementById('lumenThemeToggle');if(!btn)return;btn.onclick=function(){var cur=document.documentElement.getAttribute('data-theme')==='dark'?'dark':'light';var next=cur==='dark'?'light':'dark';document.documentElement.setAttribute('data-theme',next);try{localStorage.setItem('lumen-theme',next);}catch(e){}};})();`;

export const LUMEN_TOKENS_CSS = `
/* ===== Lumen Design System 2 — Atelier (Light, default) ===== */
:root,
[data-theme="light"] {
  color-scheme: light;
  --bg:            #f7f6f2;
  --bg-deep:       #efece5;
  --surface:       #fffdfa;
  --surface-2:     #fbf7f0;
  --surface-hover: #f2ede4;
  --border:        #e7e1d8;
  --border-strong: #cdc4b6;
  --text:          #1f1a17;
  --text-soft:     #443a32;
  --muted:         #71675d;

  --accent:        #9f4f24;
  --accent-soft:   #f4dfd2;
  --accent-strong: #843c15;
  --accent-2:      #2563bb;
  --accent-2-soft: #dbe7f7;
  --on-accent:     #fffdfa;

  --success:       #2f7d52; --success-soft: #e4f0e8;
  --warn:          #a85e10; --warn-soft:    #fff8ec; --warn-border: #d48a2f;
  --danger:        #b04545; --danger-soft:  #fbe9e7;
  --info:          #2563bb; --info-soft:    #dbe7f7;
  --fixed:         #6c4dab; --fixed-soft:   #f1ecfa;

  --code-bg:       #f4f1ea;
  --code-text:     #1f1a17;

  --shadow-shell:  0 12px 36px rgba(31, 26, 23, 0.06);
  --shadow-pop:    0 16px 48px rgba(31, 26, 23, 0.12);

  --font-sans:  'IBM Plex Sans', 'IBM Plex Sans SC', ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;
  --font-mono:  'IBM Plex Mono', ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  --font-serif: 'Iowan Old Style', 'Songti SC', Georgia, serif;

  --radius-input: 10px;
  --radius-md:    12px;
  --radius-card:  16px;
  --radius-shell: 20px;
  --radius-pill:  999px;

  --ease: cubic-bezier(0.4, 0, 0.2, 1);
  --dur:  150ms;
}

/* ===== Lumen Design System 2 — Vault (Dark) ===== */
[data-theme="dark"] {
  color-scheme: dark;
  --bg:            #0a0e16;
  --bg-deep:       #05080d;
  --surface:       #11161f;
  --surface-2:     #161c27;
  --surface-hover: #1c2432;
  --border:        #1f2937;
  --border-strong: #2c3a4f;
  --text:          #e6edf5;
  --text-soft:     #c2cfde;
  --muted:         #7d8aa0;

  --accent:        #3b82f6;
  --accent-soft:   rgba(59, 130, 246, 0.16);
  --accent-strong: #5b98f8;
  --accent-2:      #06b6d4;
  --accent-2-soft: rgba(6, 182, 212, 0.16);
  --on-accent:     #081120;

  --success:       #22c55e; --success-soft: rgba(34, 197, 94, 0.14);
  --warn:          #fbbf24; --warn-soft:    rgba(245, 158, 11, 0.12); --warn-border: #f59e0b;
  --danger:        #f87171; --danger-soft:  rgba(248, 113, 113, 0.14);
  --info:          #06b6d4; --info-soft:    rgba(6, 182, 212, 0.16);
  --fixed:         #a78bfa; --fixed-soft:   rgba(167, 139, 250, 0.16);

  --code-bg:       #0e1420;
  --code-text:     #e6edf5;

  --shadow-shell:  0 12px 36px rgba(0, 0, 0, 0.55);
  --shadow-pop:    0 18px 52px rgba(0, 0, 0, 0.7);
}

*, *::before, *::after { box-sizing: border-box; }
html { font-size: 14px; }
body {
  margin: 0;
  min-width: 320px;
  font-family: var(--font-sans);
  line-height: 1.5;
  color: var(--text);
  background: var(--bg);
  font-synthesis: none;
  text-rendering: optimizeLegibility;
  -webkit-font-smoothing: antialiased;
}
::selection { background: var(--accent-soft); color: var(--text); }
:focus-visible { outline: 3px solid color-mix(in srgb, var(--accent) 32%, transparent); outline-offset: 2px; }
code { font-family: var(--font-mono); font-size: 0.92em; background: var(--code-bg); color: var(--code-text); padding: 0.1em 0.35em; border-radius: 6px; }
.lm-dot { display: inline-block; width: 7px; height: 7px; border-radius: var(--radius-pill); background: currentColor; flex: none; }
.lm-dot-pulse { animation: lm-pulse 1.4s ease-in-out infinite; }
@keyframes lm-pulse { 0%, 100% { opacity: 1; } 50% { opacity: 0.28; } }
.lm-theme-btn {
  display: inline-flex; align-items: center; justify-content: center;
  width: 32px; height: 32px;
  background: var(--surface); color: var(--text-soft);
  border: 1px solid var(--border); border-radius: var(--radius-input);
  cursor: pointer; transition: background var(--dur) var(--ease), border-color var(--dur) var(--ease);
}
.lm-theme-btn:hover { background: var(--surface-hover); border-color: var(--border-strong); color: var(--text); }
[data-theme="light"] .lm-icon-sun { display: none; }
[data-theme="light"] .lm-icon-moon { display: block; }
[data-theme="dark"] .lm-icon-sun { display: block; }
[data-theme="dark"] .lm-icon-moon { display: none; }
.lm-eyebrow { font-size: 11px; font-weight: 600; text-transform: uppercase; letter-spacing: 0.08em; color: var(--muted); }
`;
