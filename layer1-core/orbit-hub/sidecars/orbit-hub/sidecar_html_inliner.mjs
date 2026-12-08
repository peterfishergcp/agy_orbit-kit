/**
 * Zero-Subresource HTML Inliner & Host Dark-Mode Bridge (`sidecar_html_inliner.mjs`)
 *
 * Serves a 100% self-contained single HTML document on `GET /`:
 *   - Inlines stylesheets (`sidecar_common.css`, `styles.css`)
 *   - Inlines official `sidecar_sdk/preload.js`
 *   - Propagates `?token=` and `X-Sidecar-Token` strictly in memory for relative sidecar RPCs
 *   - Synchronizes light/dark mode from host inline `--background`, OS media query, or toggle
 *   - Escapes `<\/script`, `<\/style`, and `<\!--` safely during inline substitution
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

function escapeCssForInlineStyle(css) {
  return String(css || '').replace(/<\/(style)/gi, '<\\/$1');
}

function escapeJsForInlineScript(js) {
  return String(js || '')
    .replace(/<\/(script)/gi, '<\\/$1')
    .replace(/<!--/g, '<\\!--');
}

let cachedPreloadJs = null;
export function readOfficialPreloadJs() {
  if (cachedPreloadJs !== null) return cachedPreloadJs;
  const candidates = [];
  try {
    const sdkEntry = fileURLToPath(import.meta.resolve('sidecar_sdk'));
    const sdkDir = path.dirname(sdkEntry);
    candidates.push(path.join(sdkDir, 'preload.js'));
    candidates.push(path.join(sdkDir, '..', 'preload.js'));
  } catch {}
  const home = os.homedir();
  if (process.env.SIDECAR_PRELOAD_JS_PATH) {
    candidates.push(process.env.SIDECAR_PRELOAD_JS_PATH);
  }
  if (process.env.ANTIGRAVITY_APP_DATA_DIR) {
    candidates.push(path.join(process.env.ANTIGRAVITY_APP_DATA_DIR, 'lib', 'node_modules', 'sidecar_sdk', 'preload.js'));
  }
  candidates.push(
    path.join(home, '.gemini', 'antigravity', 'lib', 'node_modules', 'sidecar_sdk', 'preload.js'),
    path.join(home, '.gemini', 'jetski', 'lib', 'node_modules', 'sidecar_sdk', 'preload.js')
  );
  for (const p of candidates) {
    try {
      if (p && fs.existsSync(p) && !fs.lstatSync(p).isSymbolicLink()) {
        cachedPreloadJs = fs.readFileSync(p, 'utf-8');
        return cachedPreloadJs;
      }
    } catch {}
  }
  cachedPreloadJs = '';
  return cachedPreloadJs;
}

export const HOST_THEME_BRIDGE_JS = `
(function () {
  'use strict';
  var params = new URLSearchParams(window.location.search || '');
  var uiToken = params.get('token') || '';
  if (!uiToken && window.location.hash && window.location.hash.indexOf('token=') !== -1) {
    try {
      var hashParams = new URLSearchParams(window.location.hash.replace(/^#\\??/, ''));
      uiToken = hashParams.get('token') || '';
    } catch (e) {}
  }
  window.__ORBIT_UI_TOKEN__ = uiToken;

  function isRelativeSidecarUrl(rawUrl) {
    return typeof rawUrl === 'string' && rawUrl.charAt(0) === '/' && rawUrl.charAt(1) !== '/';
  }

  function withUiTokenUrl(rawUrl) {
    var u = String(rawUrl || '');
    if (!uiToken || !isRelativeSidecarUrl(u)) return u;
    if (/[?&]token=/.test(u)) return u;
    return u + (u.indexOf('?') === -1 ? '?' : '&') + 'token=' + encodeURIComponent(uiToken);
  }

  if (typeof window.fetch === 'function') {
    var origWindowFetch = window.fetch.bind(window);
    var authedFetch = function (input, opts) {
      if (typeof input === 'string' || (typeof URL !== 'undefined' && input instanceof URL)) {
        var rawStr = String(input);
        var isRel = isRelativeSidecarUrl(rawStr);
        var nextUrl = isRel ? withUiTokenUrl(rawStr) : rawStr;
        var options = Object.assign({}, opts || {});
        var headers = new Headers(options.headers || {});
        if (uiToken && isRel && !headers.has('X-Sidecar-Token')) {
          headers.set('X-Sidecar-Token', uiToken);
        }
        if (isRel && options.method && options.method.toUpperCase() === 'POST' && typeof options.body === 'string' && !headers.has('Content-Type')) {
          headers.set('Content-Type', 'application/json');
        }
        options.headers = headers;
        return origWindowFetch(nextUrl, options);
      }
      return origWindowFetch(input, opts);
    };
    try { window.fetch = authedFetch; } catch (e) {}
    try {
      if (window.sidecar && typeof window.sidecar === 'object') window.sidecar.fetch = authedFetch;
      else if (!window.sidecar) window.sidecar = { fetch: authedFetch };
    } catch (e) {}
  }

  var THEME_KEY = 'orbit-sidecar-theme-override';
  function getOverride() {
    var qTheme = params.get('theme');
    if (qTheme === 'dark' || qTheme === 'light') return qTheme;
    try {
      var v = window.localStorage.getItem(THEME_KEY);
      if (v === 'dark' || v === 'light') return v;
    } catch (e) {}
    return 'auto';
  }

  function parseLuminance(raw) {
    var s = String(raw || '').trim();
    if (!s) return null;
    var hex = s.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i);
    if (hex) {
      var h = hex[1];
      var r = parseInt(h.length === 3 ? h[0] + h[0] : h.slice(0, 2), 16);
      var g = parseInt(h.length === 3 ? h[1] + h[1] : h.slice(2, 4), 16);
      var b = parseInt(h.length === 3 ? h[2] + h[2] : h.slice(4, 6), 16);
      return (0.299 * r + 0.587 * g + 0.114 * b) / 255;
    }
    var rgb = s.match(/rgba?\\(\\s*(\\d+)[,\\s]+(\\d+)[,\\s]+(\\d+)/i);
    if (rgb) return (0.299 * Number(rgb[1]) + 0.587 * Number(rgb[2]) + 0.114 * Number(rgb[3])) / 255;
    return null;
  }

  function detectIsDark() {
    var ov = getOverride();
    if (ov === 'dark') return true;
    if (ov === 'light') return false;
    var rootStyle = document.documentElement.style;
    var lum = parseLuminance(rootStyle.getPropertyValue('--background'));
    if (lum !== null) return lum < 0.45;
    var fgLum = parseLuminance(rootStyle.getPropertyValue('--foreground'));
    if (fgLum !== null) return fgLum > 0.55;
    return Boolean(window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches);
  }

  function applyTheme() {
    var dark = detectIsDark();
    var root = document.documentElement;
    root.setAttribute('data-theme', dark ? 'dark' : 'light');
    root.classList.toggle('dark', dark);
    root.style.colorScheme = dark ? 'dark' : 'light';
    var btn = document.getElementById('btn-theme-toggle');
    if (btn) {
      btn.textContent = dark ? 'Light' : 'Dark';
      btn.title = 'Toggle light or dark appearance';
    }
  }

  window.__toggleOrbitTheme = function () {
    var curDark = document.documentElement.getAttribute('data-theme') === 'dark';
    var next = curDark ? 'light' : 'dark';
    try { window.localStorage.setItem(THEME_KEY, next); } catch (e) {}
    applyTheme();
  };

  window.addEventListener('message', function (ev) {
    if (ev && ev.data && ev.data.type === 'theme-change') setTimeout(applyTheme, 0);
  });

  function wire() {
    applyTheme();
    var btn = document.getElementById('btn-theme-toggle');
    if (btn && !btn.__orbitBound) {
      btn.__orbitBound = true;
      btn.addEventListener('click', window.__toggleOrbitTheme);
    }
  }

  applyTheme();
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', wire);
  else wire();
})();
`;

export function buildInlinedSidecarHtml(sidecarDir, scriptFiles = ['sidecar_common.js', 'app.js'], cssFiles = ['sidecar_common.css', 'styles.css']) {
  const rawHtml = fs.readFileSync(path.join(sidecarDir, 'index.html'), 'utf-8');
  const combinedCss = cssFiles
    .map((cf) => {
      const p = path.join(sidecarDir, path.basename(cf));
      return fs.existsSync(p) ? fs.readFileSync(p, 'utf-8') : '';
    })
    .filter(Boolean)
    .join('\n\n');
  const preloadJs = readOfficialPreloadJs();

  let out = rawHtml;
  out = out.replace(
    /<link\s+rel=["']stylesheet["']\s+href=["']\/styles\.css["']\s*\/?>/i,
    () => `<style>\n${escapeCssForInlineStyle(combinedCss)}\n</style>`
  );
  out = out.replace(
    /<script\s+src=["']\/preload\.js["']\s*><\/script>/i,
    () =>
      `<script>\n${escapeJsForInlineScript(preloadJs)}\n</script>\n` +
      `<script>\n${escapeJsForInlineScript(HOST_THEME_BRIDGE_JS)}\n</script>`
  );
  for (const sf of scriptFiles) {
    const sfPath = path.join(sidecarDir, path.basename(sf));
    if (!fs.existsSync(sfPath)) continue;
    const code = fs.readFileSync(sfPath, 'utf-8');
    const reTag = new RegExp(`<script\\s+src=["']\\/${sf.replace('.', '\\.')}["']\\s*><\\/script>`, 'i');
    out = out.replace(reTag, () => `<script>\n${escapeJsForInlineScript(code)}\n</script>`);
  }
  return out;
}
