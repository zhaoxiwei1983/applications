/* EVLAB 可视化编辑后台 · 前端运行时（v5.38）
 * 读取 /api/site-edit 发布配置，在不改动业务渲染逻辑的前提下应用：
 * 文案覆盖、元素样式、显隐、区块顺序、主题变量与自定义 CSS。
 */
(function () {
  'use strict';
  var STYLE_ID = 'cms-runtime-style';
  var lastConfig = null;
  var textOriginals = new Map();

  function emptyConfig() {
    return { version: 1, texts: {}, styles: {}, hidden: [], order: [], theme: {}, css: '' };
  }
  function normalize(cfg) {
    cfg = cfg && typeof cfg === 'object' ? cfg : {};
    return {
      version: 1,
      updatedAt: cfg.updatedAt || '',
      texts: cfg.texts && typeof cfg.texts === 'object' ? cfg.texts : {},
      styles: cfg.styles && typeof cfg.styles === 'object' ? cfg.styles : {},
      hidden: Array.isArray(cfg.hidden) ? cfg.hidden.filter(Boolean) : [],
      order: Array.isArray(cfg.order) ? cfg.order.filter(Boolean) : [],
      theme: cfg.theme && typeof cfg.theme === 'object' ? cfg.theme : {},
      css: typeof cfg.css === 'string' ? cfg.css : ''
    };
  }
  function kebab(k) {
    return String(k).replace(/[A-Z]/g, function (m) { return '-' + m.toLowerCase(); });
  }
  function buildCss(cfg) {
    var css = '';
    Object.keys(cfg.theme).forEach(function (k) {
      var v = cfg.theme[k];
      if (v !== '' && v != null) css += k + ':' + v + ';';
    });
    if (css) css = ':root{' + css + '}';
    Object.keys(cfg.styles).forEach(function (sel) {
      var decls = cfg.styles[sel] || {};
      var body = Object.keys(decls).map(function (k) {
        var v = decls[k];
        return v === '' || v == null ? '' : kebab(k) + ':' + v + (String(v).match(/[a-z()]/i) ? '' : '');
      }).filter(Boolean).join(';');
      if (body) css += '\n' + sel + '{' + body + '}';
    });
    if (cfg.hidden.length) css += '\n' + cfg.hidden.join(',') + '{display:none !important;}';
    if (cfg.css) css += '\n' + cfg.css;
    return css;
  }
  function ensureStyle() {
    var style = document.getElementById(STYLE_ID);
    if (!style) {
      style = document.createElement('style');
      style.id = STYLE_ID;
      style.setAttribute('data-cms', 'runtime');
      document.head.appendChild(style);
    }
    return style;
  }
  function restoreTexts(cfg) {
    if (!cfg) return;
    Object.keys(cfg.texts).forEach(function (sel) {
      var el = document.querySelector(sel);
      var old = textOriginals.get(sel);
      if (el && old != null) el.innerHTML = old;
    });
  }
  function applyTexts(cfg) {
    Object.keys(cfg.texts).forEach(function (sel) {
      var el = document.querySelector(sel);
      var text = cfg.texts[sel];
      if (!el || typeof text !== 'string') return;
      if (!textOriginals.has(sel)) textOriginals.set(sel, el.innerHTML);
      el.textContent = text;
    });
  }
  function applyOrder(cfg) {
    if (!cfg.order.length) return;
    var host = document.querySelector('main.sheet .wrap') || document.querySelector('main .wrap');
    if (!host) return;
    cfg.order.forEach(function (sel) {
      var el = document.querySelector(sel);
      if (el && el.parentElement === host) host.appendChild(el);
    });
  }
  function apply(input) {
    var cfg = normalize(input);
    restoreTexts(lastConfig);
    ensureStyle().textContent = buildCss(cfg);
    applyOrder(cfg);
    applyTexts(cfg);
    lastConfig = cfg;
    window.CMS_SITE_CONFIG = cfg;
    try { if (typeof window.__evlabRelabelBlocks === 'function') window.__evlabRelabelBlocks(); } catch (e) {}
    try { document.dispatchEvent(new CustomEvent('cms:applied', { detail: cfg })); } catch (e) {}
    return cfg;
  }
  window.CMS = { apply: apply, getConfig: function () { return lastConfig; }, empty: emptyConfig };

  window.addEventListener('message', function (ev) {
    var d = ev.data;
    if (d && d.cms === 'preview' && d.config && ev.source === window.parent) apply(d.config);
  });

  function boot() {
    fetch('/api/site-edit', { cache: 'no-store' })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (j) {
        var cfg = j && j.config ? j.config : j;
        if (cfg && (cfg.texts || cfg.styles || cfg.theme || cfg.css || cfg.hidden || cfg.order)) apply(cfg);
      })
      .catch(function () {
        fetch('https://mantledb.sh/v2/evlab-params-7k3m9x/site-edit', { cache: 'no-store' })
          .then(function (r) { return r.ok ? r.json() : null; })
          .then(function (j) { if (j) apply(j.config || j); })
          .catch(function () {});
      });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
