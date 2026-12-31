/* global QRCode, QRErrorCorrectLevel, showdown */
(function () {
  'use strict';

  window.GHS = window.GHS || {};

  var state = {
    initialized: false,
    rootEl: null,
    backdropEl: null,
    sheetEl: null,
    isOpen: false,
    savedFocusEl: null,
    previousBodyOverflow: '',
    cleanupFn: null,
    requestSeq: 0,
    reloadTimer: null
  };

  // ---------------------------------------------------------------------------
  // Safe Accessors & Fallback Utilities
  // ---------------------------------------------------------------------------

  function getApi() {
    return (window.GHS && window.GHS.api) || null;
  }

  function getIcons() {
    return (window.GHS && window.GHS.icons) || null;
  }

  function getApp() {
    return (window.GHS && window.GHS.app) || null;
  }

  function showToast(message, type) {
    if (window.GHS && window.GHS.toast && typeof window.GHS.toast.show === 'function') {
      window.GHS.toast.show(message, type || 'info');
    }
  }

  function prefersReducedMotion() {
    return Boolean(
      window.matchMedia &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches
    );
  }

  function escapeHtml(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function getIconSvg(name) {
    var icons = getIcons();
    if (icons && typeof icons.get === 'function') {
      var svg = icons.get(name);
      if (svg) return svg;
    }
    return '<svg width="18" height="18" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="10" cy="10" r="7"/></svg>';
  }

  function getFileIconMeta(fileObj) {
    var icons = getIcons();
    if (icons && typeof icons.forFile === 'function') {
      var meta = icons.forFile(fileObj);
      if (meta && meta.iconSvg) return meta;
    }
    var isDir = fileObj && fileObj.type === 'dir';
    var ext = getExtension(fileObj && fileObj.name);
    if (isDir) {
      return {
        iconSvg: getIconSvg('folder'),
        categoryClass: 'icon-folder',
        kindLabel: 'Folder'
      };
    }
    if (ext === 'ipa') {
      return {
        iconSvg: getIconSvg('file-apple'),
        categoryClass: 'icon-apple',
        kindLabel: 'iOS App Package'
      };
    }
    if (ext === 'apk') {
      return {
        iconSvg: getIconSvg('file-android'),
        categoryClass: 'icon-android',
        kindLabel: 'Android Package'
      };
    }
    return {
      iconSvg: getIconSvg('file-text'),
      categoryClass: 'icon-doc',
      kindLabel: ext ? ext.toUpperCase() + ' File' : 'Document'
    };
  }

  function getBasename(name) {
    var raw = String(name || '').replace(/\/+$/, '');
    var idx = raw.lastIndexOf('/');
    return idx >= 0 ? raw.slice(idx + 1) : (raw || 'Untitled');
  }

  function getExtension(name) {
    var base = getBasename(name);
    var dot = base.lastIndexOf('.');
    if (dot <= 0 || dot === base.length - 1) return '';
    return base.slice(dot + 1).toLowerCase();
  }

  function formatBytes(bytes) {
    var api = getApi();
    if (api && typeof api.formatBytes === 'function') {
      return api.formatBytes(bytes);
    }
    var num = Number(bytes);
    if (!isFinite(num) || num < 0) return '—';
    if (num < 1024) return num + ' B';
    if (num < 1048576) return Math.round(num / 1024) + ' KB';
    if (num < 1073741824) return (num / 1048576).toFixed(1) + ' MB';
    return (num / 1073741824).toFixed(1) + ' GB';
  }

  function formatTime(ms, relative) {
    var api = getApi();
    if (api && typeof api.formatTime === 'function') {
      return api.formatTime(ms, Boolean(relative));
    }
    if (!ms) return '—';
    var d = new Date(Number(ms));
    if (isNaN(d.getTime())) return '—';
    return d.toLocaleString();
  }

  function middleEllipsis(str, maxLen) {
    var api = getApi();
    if (api && typeof api.middleEllipsis === 'function') {
      return api.middleEllipsis(str, maxLen || 42);
    }
    var s = String(str || '');
    var limit = maxLen || 42;
    if (s.length <= limit) return s;
    var keep = Math.max(6, Math.floor((limit - 1) / 2));
    return s.slice(0, keep) + '…' + s.slice(s.length - keep);
  }

  function validateFolderName(rawName) {
    var api = getApi();
    if (api && typeof api.validateName === 'function') {
      return api.validateName(rawName);
    }
    var trimmed = String(rawName == null ? '' : rawName).trim();
    if (!trimmed) {
      return { valid: false, error: 'Enter a folder name.' };
    }
    if (trimmed === '.' || trimmed === '..') {
      return { valid: false, error: 'Choose a name other than “.” or “..”.' };
    }
    if (/[\\/:*<>|]/.test(trimmed)) {
      return { valid: false, error: 'Remove special characters: \\ / : * < > |' };
    }
    if (trimmed.indexOf('.gohttpserver-upload-') === 0) {
      return { valid: false, error: 'Choose a name without the reserved “.gohttpserver-upload-” prefix.' };
    }
    return { valid: true };
  }

  function normalizeDirPathname(dirPathname) {
    var raw = String(dirPathname || (window.location && window.location.pathname) || '/');
    raw = raw.split('?')[0].split('#')[0];
    if (!raw.startsWith('/')) raw = '/' + raw;
    return raw;
  }

  function formatDestinationPath(dirPathname) {
    var api = getApi();
    var p = normalizeDirPathname(dirPathname);
    if (api && typeof api.stripPrefix === 'function') {
      p = api.stripPrefix(p) || '/';
    }
    try {
      p = decodeURIComponent(p);
    } catch (_e) {
      // keep raw path if malformed percent sequence
    }
    if (!p.startsWith('/')) p = '/' + p;
    return p;
  }

  function joinEncodedPathFallback(dirPathname, relativeName) {
    var base = normalizeDirPathname(dirPathname).replace(/\/+$/, '');
    var segments = String(relativeName || '')
      .split('/')
      .filter(function (seg) { return seg.length > 0; })
      .map(function (seg) { return encodeURIComponent(seg); });
    return (base ? base : '') + '/' + segments.join('/');
  }

  function resolveItemUrl(fileObj, context) {
    if (context && context.itemUrl) return context.itemUrl;
    var api = getApi();
    var dirPathname = normalizeDirPathname(context && context.dirPathname);
    if (api && typeof api.buildItemUrl === 'function') {
      return api.buildItemUrl(dirPathname, fileObj.name);
    }
    return joinEncodedPathFallback(dirPathname, fileObj.name);
  }

  function resolveDownloadUrl(fileObj, context, itemUrl) {
    var api = getApi();
    var dirPathname = normalizeDirPathname(context && context.dirPathname);
    if (api && typeof api.buildDownloadUrl === 'function') {
      return api.buildDownloadUrl(dirPathname, fileObj.name);
    }
    var target = itemUrl || resolveItemUrl(fileObj, context);
    return target + (target.indexOf('?') >= 0 ? '&' : '?') + 'download=true';
  }

  function resolveArchiveUrl(fileObj, context, itemUrl) {
    var api = getApi();
    var dirPathname = normalizeDirPathname(context && context.dirPathname);
    if (api && typeof api.buildArchiveUrl === 'function') {
      return api.buildArchiveUrl(dirPathname, fileObj.name);
    }
    var target = (itemUrl || resolveItemUrl(fileObj, context)).replace(/\/+$/, '');
    return target + '/?op=archive';
  }

  function isInstallableFile(filename) {
    var api = getApi();
    if (api && typeof api.isMobileInstallable === 'function') {
      return Boolean(api.isMobileInstallable(filename));
    }
    var ext = getExtension(filename);
    return ext === 'ipa' || ext === 'apk';
  }

  function resolveInstallUrl(fileObj, context, itemUrl) {
    var api = getApi();
    var dirPathname = normalizeDirPathname(context && context.dirPathname);
    if (api && typeof api.buildInstallUrl === 'function') {
      return api.buildInstallUrl(dirPathname, fileObj.name);
    }
    var origin = (window.location && window.location.origin) || '';
    var prefix = (window.GHS && window.GHS.config && window.GHS.config.prefix) || '';
    var ext = getExtension(fileObj && fileObj.name);
    var target = itemUrl || resolveItemUrl(fileObj, context);
    if (ext === 'ipa') {
      var rel = target;
      if (prefix && rel.indexOf(prefix) === 0) {
        rel = rel.slice(prefix.length);
      }
      if (!rel.startsWith('/')) rel = '/' + rel;
      return origin + prefix + '/-/ipa/link' + rel;
    }
    return toAbsoluteUrl(target);
  }

  function toAbsoluteUrl(urlOrPath) {
    var str = String(urlOrPath || '');
    if (/^https?:\/\//i.test(str) || /^itms-services:/i.test(str)) {
      return str;
    }
    var origin = (window.location && window.location.origin) || '';
    if (!str.startsWith('/')) str = '/' + str;
    return origin + str;
  }

  function copyLinkAction(url, triggerEl) {
    var app = getApp();
    var fullUrl = toAbsoluteUrl(url);
    if (app && typeof app.copyLink === 'function') {
      app.copyLink(fullUrl, triggerEl);
      return;
    }
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      navigator.clipboard.writeText(fullUrl).then(function () {
        showToast('Link Copied', 'success');
      }).catch(function () {
        fallbackCopyText(fullUrl);
      });
    } else {
      fallbackCopyText(fullUrl);
    }
  }

  function fallbackCopyText(text) {
    try {
      var ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', 'readonly');
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      ta.style.left = '-9999px';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      document.body.removeChild(ta);
      showToast('Link Copied', 'success');
    } catch (_err) {
      showToast('Unable to copy link automatically', 'error');
    }
  }

  function triggerAppReloadDebounced() {
    if (state.reloadTimer) {
      clearTimeout(state.reloadTimer);
    }
    state.reloadTimer = setTimeout(function () {
      state.reloadTimer = null;
      var app = getApp();
      if (app && typeof app.reload === 'function') {
        app.reload();
      }
    }, 80);
  }

  // ---------------------------------------------------------------------------
  // Zero-Specificity (:where) Structural Layout Safety Net
  // ---------------------------------------------------------------------------

  function injectStructuralDefaults() {
    if (typeof document === 'undefined' || document.getElementById('ghs-sheets-structural-css')) {
      return;
    }
    var style = document.createElement('style');
    style.id = 'ghs-sheets-structural-css';
    style.textContent = [
      ':where(.ghs-sheet-heading){display:flex;align-items:center;gap:0.75rem;min-width:0;flex:1;}',
      ':where(.ghs-sheet-heading-text){min-width:0;flex:1;}',
      ':where(.ghs-sheet-title){margin:0;word-break:break-word;}',
      ':where(.ghs-sheet-subtitle){margin:0.1875rem 0 0;word-break:break-word;}',
      ':where(.ghs-sheet-close){flex-shrink:0;}',
      ':where(.ghs-quicklook-stage){width:100%;box-sizing:border-box;overflow:hidden;}',
      ':where(.ghs-quicklook-stage img){max-width:100%;max-height:54vh;width:auto;height:auto;object-fit:contain;display:block;margin:0 auto;border-radius:var(--radius-sm,8px);}',
      ':where(.ghs-quicklook-stage video){max-width:100%;max-height:54vh;width:100%;display:block;margin:0 auto;border-radius:var(--radius-sm,8px);background:#000;}',
      ':where(.ghs-quicklook-stage audio){width:100%;max-width:28rem;display:block;margin:0.75rem auto 0;}',
      ':where(.ghs-quicklook-stage iframe){width:100%;height:min(58vh,32rem);border:0;display:block;border-radius:var(--radius-sm,8px);background:var(--bg-surface,#fff);}',
      ':where(.ghs-quicklook-stage pre){margin:0;padding:1rem;max-height:52vh;overflow:auto;width:100%;box-sizing:border-box;text-align:left;font-family:var(--font-mono,ui-monospace,SFMono-Regular,Menlo,monospace);font-size:0.8125rem;line-height:1.55;tab-size:4;}',
      ':where(.ghs-quicklook-stage .markdown-body){max-height:52vh;overflow:auto;width:100%;box-sizing:border-box;text-align:left;padding:0.25rem;}',
      ':where(.ghs-ql-card){display:flex;flex-direction:column;align-items:center;justify-content:center;text-align:center;padding:1.5rem 1rem;gap:0.625rem;}',
      ':where(.ghs-ql-card-actions){display:flex;flex-wrap:wrap;align-items:center;justify-content:center;gap:0.625rem;margin-top:0.375rem;}',
      ':where(.ghs-ql-pdf-bar){display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:0.5rem;padding:0.5rem 0.75rem;font-size:0.8125rem;color:var(--text-secondary,#6e6e73);}',
      ':where(.ghs-meta-grid){display:grid;grid-template-columns:repeat(auto-fit,minmax(11rem,1fr));gap:0.625rem 1rem;margin-top:0.875rem;}',
      ':where(.ghs-meta-item){display:flex;flex-direction:column;gap:0.125rem;min-width:0;}',
      ':where(.ghs-meta-label){font-size:0.75rem;font-weight:500;color:var(--text-secondary,#6e6e73);}',
      ':where(.ghs-meta-value){font-size:0.875rem;font-weight:500;color:var(--text-primary,#1d1d1f);font-variant-numeric:tabular-nums;word-break:break-word;}',
      ':where(.ghs-meta-mono){font-family:var(--font-mono,ui-monospace,SFMono-Regular,Menlo,monospace);font-size:0.8125rem;}',
      ':where(.ghs-qr-stage){display:flex;flex-direction:column;align-items:center;gap:1rem;text-align:center;}',
      ':where(.ghs-qr-frame){background:#FFFFFF !important;padding:16px;border-radius:var(--radius-lg,16px);display:inline-flex;align-items:center;justify-content:center;box-shadow:0 1px 3px rgba(0,0,0,0.12);}',
      ':where(.ghs-url-box){width:100%;box-sizing:border-box;word-break:break-all;font-family:var(--font-mono,ui-monospace,SFMono-Regular,Menlo,monospace);font-size:0.75rem;line-height:1.45;text-align:left;user-select:all;}',
      ':where(.ghs-upload-item-top){display:flex;align-items:center;justify-content:space-between;gap:0.625rem;min-width:0;}',
      ':where(.ghs-upload-item-info){display:flex;align-items:center;gap:0.5rem;min-width:0;flex:1;}',
      ':where(.ghs-upload-item-name){font-size:0.875rem;font-weight:500;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}',
      ':where(.ghs-upload-item-meta){font-size:0.75rem;color:var(--text-secondary,#6e6e73);font-variant-numeric:tabular-nums;display:flex;align-items:center;justify-content:space-between;gap:0.5rem;margin-top:0.25rem;}',
      ':where(.ghs-upload-item.is-error .ghs-upload-status){color:var(--danger,#d70015);}',
      ':where(.ghs-upload-item.is-done .ghs-upload-status){color:var(--success,#1d8348);}',
      ':where(.ghs-action-item){width:100%;min-height:48px;display:flex;align-items:center;gap:0.75rem;text-align:left;cursor:pointer;box-sizing:border-box;}',
      ':where(.ghs-action-item.is-danger){color:var(--danger,#d70015);}',
      ':where(.ghs-sheet-footer-group){display:flex;flex-wrap:wrap;align-items:center;gap:0.5rem;}'
    ].join('\n');
    if (document.head) {
      document.head.appendChild(style);
    }
  }

  // ---------------------------------------------------------------------------
  // Core Sheet Lifecycle, Accessibility Focus Trap & Swipe-Down Gesture
  // ---------------------------------------------------------------------------

  function ensureRoot() {
    if (typeof document === 'undefined') return null;
    if (state.rootEl && document.body.contains(state.rootEl)) {
      return state.rootEl;
    }
    var el = document.getElementById('ghs-sheet-root');
    if (!el && document.body) {
      el = document.createElement('div');
      el.id = 'ghs-sheet-root';
      document.body.appendChild(el);
    }
    state.rootEl = el;
    return el;
  }

  function getFocusableElements(container) {
    if (!container) return [];
    var selector = [
      'a[href]',
      'button:not([disabled])',
      'input:not([disabled]):not([type="hidden"])',
      'select:not([disabled])',
      'textarea:not([disabled])',
      'audio[controls]',
      'video[controls]',
      'iframe',
      '[tabindex]:not([tabindex="-1"])'
    ].join(',');
    var nodes = Array.prototype.slice.call(container.querySelectorAll(selector));
    return nodes.filter(function (el) {
      if (el.hidden || el.getAttribute('aria-hidden') === 'true') return false;
      if (typeof window.getComputedStyle === 'function') {
        var cs = window.getComputedStyle(el);
        if (cs.display === 'none' || cs.visibility === 'hidden') return false;
      }
      return true;
    });
  }

  function handleDocumentKeydown(e) {
    if (!state.isOpen || !state.sheetEl) return;

    if (e.key === 'Escape' || (e.key === '.' && e.metaKey)) {
      e.preventDefault();
      e.stopPropagation();
      closeAll();
      return;
    }

    if (e.key === 'Tab') {
      var focusables = getFocusableElements(state.sheetEl);
      if (focusables.length === 0) {
        e.preventDefault();
        state.sheetEl.focus();
        return;
      }
      var first = focusables[0];
      var last = focusables[focusables.length - 1];
      var active = document.activeElement;

      if (e.shiftKey) {
        if (active === first || !state.sheetEl.contains(active)) {
          e.preventDefault();
          last.focus();
        }
      } else {
        if (active === last || !state.sheetEl.contains(active)) {
          e.preventDefault();
          first.focus();
        }
      }
    }
  }

  function attachSwipeToDismiss(sheetEl) {
    var handles = Array.prototype.slice.call(
      sheetEl.querySelectorAll('.ghs-sheet-grabber, .ghs-sheet-header')
    );
    if (!handles.length) return function () {};

    var tracking = false;
    var startY = 0;
    var startX = 0;
    var currentDeltaY = 0;
    var startTime = 0;

    function onTouchStart(e) {
      if (!e.touches || e.touches.length !== 1) return;
      var target = e.target;
      if (target && target.closest && target.closest('button, a, input, textarea, select')) {
        return;
      }
      tracking = true;
      startY = e.touches[0].clientY;
      startX = e.touches[0].clientX;
      currentDeltaY = 0;
      startTime = Date.now();
      if (!prefersReducedMotion()) {
        sheetEl.style.transition = 'none';
      }
    }

    function onTouchMove(e) {
      if (!tracking || !e.touches || e.touches.length !== 1) return;
      var dy = e.touches[0].clientY - startY;
      var dx = Math.abs(e.touches[0].clientX - startX);
      if (dy < 0 || (dx > dy && dy < 16)) {
        currentDeltaY = 0;
        if (!prefersReducedMotion()) {
          sheetEl.style.transform = '';
        }
        return;
      }
      if (dy > 6 && e.cancelable) {
        e.preventDefault();
      }
      currentDeltaY = dy;
      if (!prefersReducedMotion()) {
        sheetEl.style.transform = 'translateY(' + Math.round(dy) + 'px)';
      }
    }

    function onTouchEnd() {
      if (!tracking) return;
      tracking = false;
      var elapsed = Math.max(1, Date.now() - startTime);
      var velocity = currentDeltaY / elapsed;
      sheetEl.style.transition = '';

      if (currentDeltaY > 76 || (currentDeltaY > 36 && velocity > 0.55)) {
        closeAll();
      } else {
        sheetEl.style.transform = '';
      }
      currentDeltaY = 0;
    }

    handles.forEach(function (h) {
      h.addEventListener('touchstart', onTouchStart, { passive: true });
      h.addEventListener('touchmove', onTouchMove, { passive: false });
      h.addEventListener('touchend', onTouchEnd, { passive: true });
      h.addEventListener('touchcancel', onTouchEnd, { passive: true });
    });

    return function cleanupTouch() {
      handles.forEach(function (h) {
        h.removeEventListener('touchstart', onTouchStart);
        h.removeEventListener('touchmove', onTouchMove);
        h.removeEventListener('touchend', onTouchEnd);
        h.removeEventListener('touchcancel', onTouchEnd);
      });
    };
  }

  function init() {
    if (typeof document === 'undefined') return;
    ensureRoot();
    injectStructuralDefaults();
    if (!state.initialized) {
      document.addEventListener('keydown', handleDocumentKeydown, true);
      state.initialized = true;
    }
  }

  /**
   * Mounts a single modal sheet at a time (`sheets.md`: "Display only one sheet at a time").
   * If transitioning from an existing open sheet, closes the previous sheet cleanly while
   * preserving the original main-view trigger element for focus restoration.
   */
  function mountSheet(config) {
    init();
    var root = ensureRoot();
    if (!root) return null;

    state.requestSeq += 1;
    var preservedTrigger = state.isOpen ? state.savedFocusEl : document.activeElement;

    if (state.isOpen) {
      teardownCurrentSheet(false);
    } else {
      state.previousBodyOverflow = document.body ? document.body.style.overflow : '';
      if (document.body) {
        document.body.style.overflow = 'hidden';
      }
    }

    state.savedFocusEl = preservedTrigger || null;

    var backdrop = document.createElement('div');
    backdrop.className = 'ghs-backdrop';

    var sheet = document.createElement('div');
    var sizeClass = config.sizeClass || 'ghs-sheet-md';
    sheet.className = 'ghs-sheet ' + sizeClass;
    sheet.setAttribute('role', config.role || 'dialog');
    sheet.setAttribute('aria-modal', 'true');
    sheet.setAttribute('aria-labelledby', 'ghs-sheet-title');
    if (config.describedById) {
      sheet.setAttribute('aria-describedby', config.describedById);
    }
    sheet.setAttribute('tabindex', '-1');
    sheet.innerHTML = config.html;

    backdrop.appendChild(sheet);
    root.innerHTML = '';
    root.appendChild(backdrop);

    backdrop.addEventListener('click', function (e) {
      if (e.target === backdrop) {
        closeAll();
      }
    });

    var closeBtns = sheet.querySelectorAll('[data-ghs-sheet-close]');
    for (var i = 0; i < closeBtns.length; i++) {
      closeBtns[i].addEventListener('click', function () {
        closeAll();
      });
    }

    var cleanupTouch = attachSwipeToDismiss(sheet);

    state.backdropEl = backdrop;
    state.sheetEl = sheet;
    state.isOpen = true;
    state.cleanupFn = function () {
      cleanupTouch();
      var mediaNodes = sheet.querySelectorAll('audio, video');
      for (var m = 0; m < mediaNodes.length; m++) {
        try {
          mediaNodes[m].pause();
          mediaNodes[m].removeAttribute('src');
        } catch (_err) {
          // ignore media cleanup error
        }
      }
      if (typeof config.onCleanup === 'function') {
        config.onCleanup();
      }
    };

    if (prefersReducedMotion()) {
      backdrop.classList.add('is-open');
      sheet.classList.add('is-open');
    } else {
      backdrop.offsetHeight; // force initial style calculation before transition
      backdrop.classList.add('is-open');
      sheet.classList.add('is-open');
    }

    var focusTarget = null;
    if (config.initialFocusSelector) {
      focusTarget = sheet.querySelector(config.initialFocusSelector);
    }
    if (!focusTarget) {
      var focusables = getFocusableElements(sheet);
      focusTarget = focusables[0] || sheet;
    }
    try {
      focusTarget.focus({ preventScroll: true });
    } catch (_e) {
      try { focusTarget.focus(); } catch (_e2) { /* noop */ }
    }

    if (typeof window.requestAnimationFrame === 'function') {
      window.requestAnimationFrame(function () {
        if (!state.isOpen || state.sheetEl !== sheet) return;
        var rafTarget = (config.initialFocusSelector && sheet.querySelector(config.initialFocusSelector)) ||
          getFocusableElements(sheet)[0] ||
          focusTarget;
        if (
          rafTarget &&
          document.activeElement !== rafTarget &&
          (!sheet.contains(document.activeElement) || document.activeElement === sheet)
        ) {
          try {
            rafTarget.focus({ preventScroll: true });
          } catch (_e3) {
            try { rafTarget.focus(); } catch (_e4) { /* noop */ }
          }
        }
      });
    }

    return {
      backdrop: backdrop,
      sheet: sheet,
      requestId: state.requestSeq
    };
  }

  function teardownCurrentSheet(restoreFocus) {
    if (typeof state.cleanupFn === 'function') {
      var fn = state.cleanupFn;
      state.cleanupFn = null;
      try { fn(); } catch (_err) { /* noop */ }
    }

    if (state.rootEl) {
      state.rootEl.innerHTML = '';
    }
    state.backdropEl = null;
    state.sheetEl = null;
    state.isOpen = false;

    if (restoreFocus) {
      if (document && document.body) {
        document.body.style.overflow = state.previousBodyOverflow || '';
      }
      var toFocus = state.savedFocusEl;
      state.savedFocusEl = null;
      if (toFocus && typeof toFocus.focus === 'function' && document.contains(toFocus)) {
        try {
          toFocus.focus({ preventScroll: true });
        } catch (_e) {
          try { toFocus.focus(); } catch (_e2) { /* noop */ }
        }
      } else {
        var main = document && document.getElementById('ghs-main-content');
        if (main && typeof main.focus === 'function') {
          if (!main.hasAttribute('tabindex')) main.setAttribute('tabindex', '-1');
          try { main.focus({ preventScroll: true }); } catch (_e3) { /* noop */ }
        }
      }
    }
  }

  function closeAll() {
    if (!state.isOpen && (!state.rootEl || state.rootEl.innerHTML === '')) {
      return;
    }
    state.requestSeq += 1;
    teardownCurrentSheet(true);
  }

  function isOpen() {
    return Boolean(state.isOpen);
  }

  // ---------------------------------------------------------------------------
  // 1. Finder Quick Look (`openQuickLook`)
  // ---------------------------------------------------------------------------

  function buildMetaGridHtml(rows) {
    return rows.map(function (row) {
      var valueCls = 'ghs-meta-value' + (row.mono ? ' ghs-meta-mono' : '');
      return (
        '<div class="ghs-meta-item">' +
          '<span class="ghs-meta-label">' + escapeHtml(row.label) + '</span>' +
          '<span class="' + valueCls + '">' + escapeHtml(row.value) + '</span>' +
        '</div>'
      );
    }).join('');
  }

  function buildMetadataRows(fileObj, iconMeta, info, itemUrl) {
    var isDir = fileObj && fileObj.type === 'dir';
    var sizeVal = (info && typeof info.size === 'number' && !isDir) ? info.size : fileObj.size;
    var mtimeVal = (info && info.mtime) ? info.mtime : fileObj.mtime;
    var rawPath = (info && info.path) || (fileObj && fileObj.path) || itemUrl || fileObj.name;
    try {
      rawPath = decodeURIComponent(rawPath);
    } catch (_e) {
      // keep raw
    }
    if (!String(rawPath).startsWith('/')) rawPath = '/' + rawPath;

    var rows = [
      { label: 'Kind', value: isDir ? 'Folder' : iconMeta.kindLabel },
      { label: isDir ? 'Calculated Size' : 'Size', value: formatBytes(sizeVal) },
      { label: 'Modified', value: formatTime(mtimeVal, false) },
      { label: 'Path', value: rawPath, mono: true }
    ];

    if (info && info.extra && typeof info.extra === 'object') {
      var extra = info.extra;
      if (extra.packageName) {
        rows.unshift({ label: 'Package Name', value: String(extra.packageName), mono: true });
      }
      if (extra.version && (extra.version.name || extra.version.code != null)) {
        if (extra.version.name) {
          rows.push({ label: 'Version Name', value: String(extra.version.name) });
        }
        if (extra.version.code != null) {
          rows.push({ label: 'Version Code', value: String(extra.version.code) });
        }
      }
      if (extra.mainActivity) {
        rows.push({ label: 'Main Activity', value: String(extra.mainActivity), mono: true });
      }
    }
    return rows;
  }

  function renderBinarySummaryCard(fileObj, iconMeta, info, context, itemUrl, noteText) {
    var ext = getExtension(fileObj.name);
    var displayName = getBasename(fileObj.name);
    var sizeStr = formatBytes((info && typeof info.size === 'number') ? info.size : fileObj.size);
    var downloadUrl = resolveDownloadUrl(fileObj, context, itemUrl);
    var extraBadge = '';

    if (info && info.extra && info.extra.packageName) {
      var verParts = [];
      if (info.extra.version && info.extra.version.name) {
        verParts.push('v' + info.extra.version.name);
      }
      if (info.extra.version && info.extra.version.code != null) {
        verParts.push('Build ' + info.extra.version.code);
      }
      extraBadge =
        '<div class="ghs-meta-mono" style="font-size:0.8125rem;color:var(--text-secondary);">' +
          escapeHtml(info.extra.packageName) +
          (verParts.length ? ' · ' + escapeHtml(verParts.join(' ')) : '') +
        '</div>';
    }

    var primaryActionHtml = '';
    if (ext === 'ipa') {
      var ipaUrl = resolveInstallUrl(fileObj, context, itemUrl);
      primaryActionHtml =
        '<a class="ghs-btn ghs-btn-primary" href="' + escapeHtml(ipaUrl) + '" target="_blank" rel="noopener noreferrer">' +
          getIconSvg('install') +
          '<span>Open OTA Install Page</span>' +
        '</a>';
    } else if (ext === 'apk') {
      primaryActionHtml =
        '<a class="ghs-btn ghs-btn-primary" href="' + escapeHtml(downloadUrl) + '" download>' +
          getIconSvg('install') +
          '<span>Download APK Package</span>' +
        '</a>';
    } else {
      primaryActionHtml =
        '<a class="ghs-btn ghs-btn-secondary" href="' + escapeHtml(downloadUrl) + '" download>' +
          getIconSvg('download') +
          '<span>Download File</span>' +
        '</a>';
    }

    return (
      '<div class="ghs-ql-card">' +
        '<span class="ghs-file-icon ' + escapeHtml(iconMeta.categoryClass) + '" aria-hidden="true">' +
          iconMeta.iconSvg +
        '</span>' +
        '<div style="font-weight:600;font-size:1rem;color:var(--text-primary);word-break:break-word;">' +
          escapeHtml(displayName) +
        '</div>' +
        '<div style="font-size:0.8125rem;color:var(--text-secondary);font-variant-numeric:tabular-nums;">' +
          escapeHtml(iconMeta.kindLabel + ' · ' + sizeStr) +
        '</div>' +
        extraBadge +
        (noteText
          ? '<div style="font-size:0.8125rem;color:var(--text-secondary);max-width:26rem;">' + escapeHtml(noteText) + '</div>'
          : '') +
        '<div class="ghs-ql-card-actions">' + primaryActionHtml + '</div>' +
      '</div>'
    );
  }

  function openQuickLook(fileObj, context) {
    if (!fileObj || !fileObj.name) return;
    var ctx = context || {};
    var isDir = fileObj.type === 'dir';
    var displayName = isDir ? fileObj.name : getBasename(fileObj.name);
    var iconMeta = getFileIconMeta(fileObj);
    var itemUrl = resolveItemUrl(fileObj, ctx);
    var downloadUrl = isDir
      ? resolveArchiveUrl(fileObj, ctx, itemUrl)
      : resolveDownloadUrl(fileObj, ctx, itemUrl);
    var shareUrl = toAbsoluteUrl(itemUrl);
    var installable = !isDir && isInstallableFile(fileObj.name);
    var qrTargetUrl = installable ? resolveInstallUrl(fileObj, ctx, itemUrl) : shareUrl;
    var subtitleParts = [
      isDir ? 'Folder' : iconMeta.kindLabel,
      formatBytes(fileObj.size),
      formatTime(fileObj.mtime, true)
    ];

    var initialStageHtml = isDir
      ? (
        '<div class="ghs-ql-card">' +
          '<span class="ghs-file-icon ' + escapeHtml(iconMeta.categoryClass) + '" aria-hidden="true">' +
            iconMeta.iconSvg +
          '</span>' +
          '<div style="font-weight:600;font-size:1.0625rem;color:var(--text-primary);word-break:break-word;">' +
            escapeHtml(fileObj.name) +
          '</div>' +
          '<div style="font-size:0.8125rem;color:var(--text-secondary);font-variant-numeric:tabular-nums;">' +
            'Calculated Size: ' + escapeHtml(formatBytes(fileObj.size)) +
          '</div>' +
          '<div class="ghs-ql-card-actions">' +
            '<button type="button" class="ghs-btn ghs-btn-primary" data-ql-open-dir>' +
              getIconSvg('folder') +
              '<span>Open Folder</span>' +
            '</button>' +
            '<a class="ghs-btn ghs-btn-secondary" href="' + escapeHtml(downloadUrl) + '">' +
              getIconSvg('archive') +
              '<span>Download ZIP Archive</span>' +
            '</a>' +
          '</div>' +
        '</div>'
      )
      : (
        '<div class="ghs-ql-card" aria-busy="true">' +
          '<div style="font-size:0.875rem;color:var(--text-secondary);">Loading preview…</div>' +
        '</div>'
      );

    var initialMetaHtml = buildMetaGridHtml(buildMetadataRows(fileObj, iconMeta, null, itemUrl));

    var html =
      '<div class="ghs-sheet-grabber" aria-hidden="true"></div>' +
      '<div class="ghs-sheet-header">' +
        '<div class="ghs-sheet-heading">' +
          '<span class="ghs-file-icon ' + escapeHtml(iconMeta.categoryClass) + '" aria-hidden="true">' +
            iconMeta.iconSvg +
          '</span>' +
          '<div class="ghs-sheet-heading-text">' +
            '<h2 id="ghs-sheet-title" class="ghs-sheet-title">' + escapeHtml(displayName) + '</h2>' +
            '<p class="ghs-sheet-subtitle" data-ql-subtitle>' + escapeHtml(subtitleParts.join(' · ')) + '</p>' +
          '</div>' +
        '</div>' +
        '<button type="button" class="ghs-btn ghs-btn-ghost ghs-btn-icon ghs-sheet-close" data-ghs-sheet-close aria-label="Close Quick Look" title="Close">' +
          getIconSvg('close') +
        '</button>' +
      '</div>' +
      '<div class="ghs-sheet-body">' +
        '<div class="ghs-quicklook-stage" data-ql-stage>' + initialStageHtml + '</div>' +
        '<div class="ghs-meta-grid" data-ql-meta>' + initialMetaHtml + '</div>' +
      '</div>' +
      '<div class="ghs-sheet-footer">' +
        '<div class="ghs-sheet-footer-group">' +
          '<a class="ghs-btn ghs-btn-secondary" href="' + escapeHtml(downloadUrl) + '"' + (isDir ? '' : ' download') + '>' +
            getIconSvg(isDir ? 'archive' : 'download') +
            '<span>' + (isDir ? 'Download ZIP' : 'Download') + '</span>' +
          '</a>' +
          '<button type="button" class="ghs-btn ghs-btn-secondary" data-ql-copy>' +
            getIconSvg('copy') +
            '<span>Copy Link</span>' +
          '</button>' +
          '<button type="button" class="ghs-btn ghs-btn-secondary" data-ql-qr>' +
            getIconSvg('qrcode') +
            '<span>QR Code</span>' +
          '</button>' +
        '</div>' +
        '<button type="button" class="ghs-btn ' + (isDir ? 'ghs-btn-secondary' : 'ghs-btn-primary') + '" data-ghs-sheet-close>' +
          '<span>Done</span>' +
        '</button>' +
      '</div>';

    var mounted = mountSheet({
      sizeClass: isDir ? 'ghs-sheet-md' : 'ghs-sheet-lg',
      role: 'dialog',
      html: html,
      initialFocusSelector: isDir ? '[data-ql-open-dir]' : '[data-ghs-sheet-close]'
    });
    if (!mounted) return;

    var sheet = mounted.sheet;
    var reqId = mounted.requestId;
    var stageEl = sheet.querySelector('[data-ql-stage]');
    var metaEl = sheet.querySelector('[data-ql-meta]');

    var openDirBtn = sheet.querySelector('[data-ql-open-dir]');
    if (openDirBtn) {
      openDirBtn.addEventListener('click', function () {
        var navUrl = itemUrl.endsWith('/') ? itemUrl : itemUrl + '/';
        closeAll();
        var app = getApp();
        if (app && typeof app.navigateTo === 'function') {
          app.navigateTo(navUrl);
        } else {
          window.location.href = navUrl;
        }
      });
    }

    var copyBtn = sheet.querySelector('[data-ql-copy]');
    if (copyBtn) {
      copyBtn.addEventListener('click', function () {
        copyLinkAction(shareUrl, copyBtn);
      });
    }

    var qrBtn = sheet.querySelector('[data-ql-qr]');
    if (qrBtn) {
      qrBtn.addEventListener('click', function () {
        openQRCode({
          title: displayName,
          subtitle: installable
            ? 'Scan with phone camera to install'
            : (isDir ? 'Scan to open folder on phone' : iconMeta.kindLabel),
          url: qrTargetUrl,
          isInstallable: installable,
          fileType: isDir ? 'dir' : getExtension(fileObj.name)
        });
      });
    }

    var api = getApi();
    var infoPromise = (api && typeof api.getFileInfo === 'function')
      ? api.getFileInfo(itemUrl).catch(function () { return null; })
      : Promise.resolve(null);

    infoPromise.then(function (info) {
      if (!state.isOpen || state.requestSeq !== reqId) return;

      if (metaEl && info) {
        metaEl.innerHTML = buildMetaGridHtml(buildMetadataRows(fileObj, iconMeta, info, itemUrl));
      }

      if (isDir || !stageEl) return;

      var kind = window.GHS.preview.kind(fileObj, info);

      if (kind === 'image') {
        stageEl.innerHTML = '';
        var img = document.createElement('img');
        img.src = itemUrl;
        img.alt = displayName;
        img.addEventListener('error', function () {
          if (!state.isOpen || state.requestSeq !== reqId) return;
          stageEl.innerHTML = renderBinarySummaryCard(
            fileObj, iconMeta, info, ctx, itemUrl,
            'Unable to render image preview. Download the file to view it locally.'
          );
        });
        stageEl.appendChild(img);
        return;
      }

      if (kind === 'audio') {
        stageEl.innerHTML =
          '<div class="ghs-ql-card">' +
            '<span class="ghs-file-icon ' + escapeHtml(iconMeta.categoryClass) + '" aria-hidden="true">' +
              iconMeta.iconSvg +
            '</span>' +
            '<div style="font-weight:600;font-size:0.9375rem;color:var(--text-primary);">' +
              escapeHtml(displayName) +
            '</div>' +
            '<audio controls preload="metadata" src="' + escapeHtml(itemUrl) + '"></audio>' +
          '</div>';
        return;
      }

      if (kind === 'video') {
        stageEl.innerHTML =
          '<video controls preload="metadata" playsinline src="' + escapeHtml(itemUrl) + '"></video>';
        return;
      }

      if (kind === 'pdf') {
        stageEl.innerHTML =
          '<iframe title="PDF Preview: ' + escapeHtml(displayName) + '" src="' + escapeHtml(itemUrl) + '"></iframe>' +
          '<div class="ghs-ql-pdf-bar">' +
            '<span>PDF Document Preview</span>' +
            '<a class="ghs-btn ghs-btn-secondary ghs-btn-sm" href="' + escapeHtml(downloadUrl) + '" download>' +
              getIconSvg('download') +
              '<span>Download PDF</span>' +
            '</a>' +
          '</div>';
        return;
      }

      if (kind === 'markdown' || kind === 'code') {
        window.GHS.preview.render(itemUrl, kind).then(function (html) {
          if (state.isOpen && state.requestSeq === reqId) stageEl.innerHTML = html;
        }).catch(function () {
          if (!state.isOpen || state.requestSeq !== reqId) return;
          stageEl.innerHTML = renderBinarySummaryCard(
            fileObj, iconMeta, info, ctx, itemUrl, 'Unable to load preview.'
          );
        });
        return;
      }

      // .apk / .ipa / binary / archive summary card
      stageEl.innerHTML = renderBinarySummaryCard(
        fileObj,
        iconMeta,
        info,
        ctx,
        itemUrl,
        kind === 'ipa'
          ? 'Choose QR Code below to install over the air on an iPhone or iPad.'
          : ''
      );
    });
  }

  // ---------------------------------------------------------------------------
  // 2. Upload Sheet (`openUpload`)
  // ---------------------------------------------------------------------------

  function openUpload(dirPathname, onComplete) {
    var targetDir = normalizeDirPathname(dirPathname);
    window.GHS.upload.open(targetDir, formatDestinationPath(targetDir),
      onComplete || triggerAppReloadDebounced, mountSheet, closeAll);
  }

  // ---------------------------------------------------------------------------
  // 3. New Folder Sheet (`openNewFolder`)
  // ---------------------------------------------------------------------------

  function openNewFolder(dirPathname, onCreated) {
    var targetDir = normalizeDirPathname(dirPathname);
    var destLabel = formatDestinationPath(targetDir);

    var html =
      '<div class="ghs-sheet-grabber" aria-hidden="true"></div>' +
      '<div class="ghs-sheet-header">' +
        '<div class="ghs-sheet-heading">' +
          '<div class="ghs-sheet-heading-text">' +
            '<h2 id="ghs-sheet-title" class="ghs-sheet-title">New Folder</h2>' +
            '<p class="ghs-sheet-subtitle">Create in ' + escapeHtml(destLabel) + '</p>' +
          '</div>' +
        '</div>' +
        '<button type="button" class="ghs-btn ghs-btn-ghost ghs-btn-icon ghs-sheet-close" data-ghs-sheet-close aria-label="Close New Folder" title="Close">' +
          getIconSvg('close') +
        '</button>' +
      '</div>' +
      '<form data-mkdir-form novalidate>' +
        '<div class="ghs-sheet-body">' +
          '<div class="ghs-field">' +
            '<label class="ghs-label" for="ghs-mkdir-name-input">Folder Name</label>' +
            '<input id="ghs-mkdir-name-input" class="ghs-input" type="text" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="Untitled Folder" aria-describedby="ghs-mkdir-field-error" data-mkdir-input>' +
            '<div id="ghs-mkdir-field-error" class="ghs-field-error" role="alert" aria-live="polite" hidden data-mkdir-error></div>' +
          '</div>' +
        '</div>' +
        '<div class="ghs-sheet-footer">' +
          '<button type="button" class="ghs-btn ghs-btn-secondary" data-ghs-sheet-close>Cancel</button>' +
          '<button type="submit" class="ghs-btn ghs-btn-primary" disabled data-mkdir-submit>Create Folder</button>' +
        '</div>' +
      '</form>';

    var mounted = mountSheet({
      sizeClass: 'ghs-sheet-sm',
      role: 'dialog',
      html: html,
      initialFocusSelector: '[data-mkdir-input]'
    });
    if (!mounted) return;

    var sheet = mounted.sheet;
    var reqId = mounted.requestId;
    var form = sheet.querySelector('[data-mkdir-form]');
    var input = sheet.querySelector('[data-mkdir-input]');
    var errorEl = sheet.querySelector('[data-mkdir-error]');
    var submitBtn = sheet.querySelector('[data-mkdir-submit]');
    var touched = false;
    var submitting = false;

    function setFieldError(msg) {
      if (msg) {
        errorEl.textContent = msg;
        errorEl.hidden = false;
        input.setAttribute('aria-invalid', 'true');
      } else {
        errorEl.textContent = '';
        errorEl.hidden = true;
        input.setAttribute('aria-invalid', 'false');
      }
    }

    function evaluateInput(showEmptyError) {
      var raw = input.value;
      var trimmed = raw.trim();
      if (!trimmed) {
        submitBtn.disabled = true;
        if (showEmptyError) {
          setFieldError('Enter a name for the new folder.');
        } else {
          setFieldError('');
        }
        return null;
      }
      var res = validateFolderName(trimmed);
      if (!res.valid) {
        submitBtn.disabled = true;
        setFieldError(res.error || 'Enter a valid folder name without \\ / : * < > |.');
        return null;
      }
      submitBtn.disabled = false;
      setFieldError('');
      return trimmed;
    }

    input.addEventListener('input', function () {
      if (submitting) return;
      touched = true;
      evaluateInput(false);
    });

    input.addEventListener('blur', function () {
      if (submitting || !touched) return;
      evaluateInput(false);
    });

    form.addEventListener('submit', function (e) {
      e.preventDefault();
      if (submitting) return;
      touched = true;
      var folderName = evaluateInput(true);
      if (!folderName) {
        input.focus();
        return;
      }

      submitting = true;
      input.disabled = true;
      submitBtn.disabled = true;
      submitBtn.textContent = 'Creating…';

      getApi().createDirectory(targetDir, folderName).then(function () {
        if (!state.isOpen || state.requestSeq !== reqId) return;
        closeAll();
        showToast('Created folder “' + folderName + '”', 'success');
        if (typeof onCreated === 'function') {
          onCreated(folderName);
        } else {
          triggerAppReloadDebounced();
        }
      }).catch(function (err) {
        if (!state.isOpen || state.requestSeq !== reqId) return;
        submitting = false;
        input.disabled = false;
        submitBtn.disabled = false;
        submitBtn.textContent = 'Create Folder';
        setFieldError((err && err.message) ? err.message : 'Unable to create folder. Check permissions and try again.');
        input.focus();
      });
    });
  }

  // ---------------------------------------------------------------------------
  // 4. Destructive Delete Confirmation (`openDeleteConfirm`)
  // ---------------------------------------------------------------------------

  function openDeleteConfirm(fileObj, itemUrl, onDeleted) {
    if (!fileObj && !itemUrl) return;
    var isDir = Boolean(fileObj && fileObj.type === 'dir');
    var targetUrl = itemUrl || resolveItemUrl(fileObj, null);

    var displayName = formatDestinationPath(targetUrl);
    var showPathInBody = displayName.length > 80;
    var descText = isDir
      ? 'This folder and all of its contents will be permanently removed from the server. This action cannot be undone.'
      : 'This file will be permanently removed from the server. This action cannot be undone.';

    var html =
      '<div class="ghs-sheet-header">' +
        '<div class="ghs-sheet-heading">' +
          '<div class="ghs-sheet-heading-text">' +
            '<h2 id="ghs-sheet-title" class="ghs-sheet-title">Delete ' +
              (showPathInBody ? (isDir ? 'this folder' : 'this file') : '“' + escapeHtml(displayName) + '”') +
            '?</h2>' +
          '</div>' +
        '</div>' +
      '</div>' +
      '<div class="ghs-sheet-body">' +
        (showPathInBody ? '<p class="ghs-delete-path">' + escapeHtml(displayName) + '</p>' : '') +
        '<p id="ghs-sheet-desc" style="margin:0;color:var(--text-secondary);font-size:0.9375rem;line-height:1.5;">' +
          escapeHtml(descText) +
        '</p>' +
        '<div class="ghs-field-error" role="alert" aria-live="assertive" hidden data-delete-error style="margin-top:0.75rem;"></div>' +
      '</div>' +
      '<div class="ghs-sheet-footer">' +
        '<button type="button" class="ghs-btn ghs-btn-secondary" data-delete-cancel>Cancel</button>' +
        '<button type="button" class="ghs-btn ghs-btn-danger" data-delete-confirm>Delete</button>' +
      '</div>';

    // Focus Cancel initially so accidental Return/Enter never destroys data (buttons.md › Role)
    var mounted = mountSheet({
      sizeClass: 'ghs-sheet-sm',
      role: 'alertdialog',
      describedById: 'ghs-sheet-desc',
      html: html,
      initialFocusSelector: '[data-delete-cancel]'
    });
    if (!mounted) return;

    var sheet = mounted.sheet;
    var reqId = mounted.requestId;
    var cancelBtn = sheet.querySelector('[data-delete-cancel]');
    var deleteBtn = sheet.querySelector('[data-delete-confirm]');
    var errorEl = sheet.querySelector('[data-delete-error]');
    var deleting = false;

    cancelBtn.addEventListener('click', function () {
      if (deleting) return;
      closeAll();
    });

    deleteBtn.addEventListener('click', function () {
      if (deleting) return;
      deleting = true;
      cancelBtn.disabled = true;
      deleteBtn.disabled = true;
      deleteBtn.textContent = 'Deleting…';
      errorEl.hidden = true;

      getApi().deleteItem(targetUrl).then(function () {
        if (!state.isOpen || state.requestSeq !== reqId) return;
        closeAll();
        showToast('Deleted “' + displayName + '”', 'info');
        if (typeof onDeleted === 'function') {
          onDeleted(fileObj);
        } else {
          triggerAppReloadDebounced();
        }
      }).catch(function (err) {
        if (!state.isOpen || state.requestSeq !== reqId) return;
        deleting = false;
        cancelBtn.disabled = false;
        deleteBtn.disabled = false;
        deleteBtn.textContent = 'Delete';
        errorEl.textContent = (err && err.message) ? err.message : 'Unable to delete this item.';
        errorEl.hidden = false;
      });
    });
  }

  // ---------------------------------------------------------------------------
  // 5. AirDrop-Inspired QR Code Sheet (`openQRCode`)
  // ---------------------------------------------------------------------------

  function toUtf8ByteString(str) {
    try {
      return unescape(encodeURIComponent(String(str || '')));
    } catch (_e) {
      return String(str || '');
    }
  }

  function renderHighDpiQrCanvas(canvas, text) {
    if (!canvas || typeof window.QRCode !== 'function') {
      return false;
    }
    var utf8Bytes = toUtf8ByteString(text);
    var levels = [];
    if (typeof window.QRErrorCorrectLevel !== 'undefined') {
      levels.push(window.QRErrorCorrectLevel.M, window.QRErrorCorrectLevel.L);
    } else {
      levels.push(0, 1);
    }

    var qr = null;
    for (var i = 0; i < levels.length; i++) {
      try {
        var candidate = new window.QRCode(-1, levels[i]);
        candidate.addData(utf8Bytes);
        candidate.make();
        qr = candidate;
        break;
      } catch (_err) {
        // Retry with lower error-correction level for very long URLs
      }
    }
    if (!qr) return false;

    var physicalSize = 440;
    var cssSize = 220;
    canvas.width = physicalSize;
    canvas.height = physicalSize;
    canvas.style.width = cssSize + 'px';
    canvas.style.height = cssSize + 'px';
    canvas.style.display = 'block';

    var ctx = canvas.getContext('2d');
    if (!ctx) return false;
    ctx.imageSmoothingEnabled = false;
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, physicalSize, physicalSize);

    var count = qr.getModuleCount();
    if (!count || count <= 0) return false;
    var tile = physicalSize / count;
    ctx.fillStyle = '#1D1D1F';

    for (var row = 0; row < count; row++) {
      var y0 = Math.round(row * tile);
      var y1 = Math.round((row + 1) * tile);
      var h = y1 - y0;
      for (var col = 0; col < count; col++) {
        if (qr.isDark(row, col)) {
          var x0 = Math.round(col * tile);
          var x1 = Math.round((col + 1) * tile);
          ctx.fillRect(x0, y0, x1 - x0, h);
        }
      }
    }
    return true;
  }

  function openQRCode(options) {
    var opts = options || {};
    var targetUrl = toAbsoluteUrl(opts.url || (window.location && window.location.href) || '/');
    var title = opts.title || 'Open on Phone';
    var fileType = String(opts.fileType || '').toLowerCase();
    var subtitle = opts.subtitle || (
      opts.isInstallable
        ? (fileType === 'ipa'
          ? 'Scan with iPhone or iPad Camera to install over the air'
          : 'Scan with your phone camera to download and install')
        : 'Point your phone camera at the QR code to open this link'
    );

    var html =
      '<div class="ghs-sheet-grabber" aria-hidden="true"></div>' +
      '<div class="ghs-sheet-header">' +
        '<div class="ghs-sheet-heading">' +
          '<div class="ghs-sheet-heading-text">' +
            '<h2 id="ghs-sheet-title" class="ghs-sheet-title">' + escapeHtml(title) + '</h2>' +
            '<p class="ghs-sheet-subtitle">' + escapeHtml(subtitle) + '</p>' +
          '</div>' +
        '</div>' +
        '<button type="button" class="ghs-btn ghs-btn-ghost ghs-btn-icon ghs-sheet-close" data-ghs-sheet-close aria-label="Close QR Code" title="Close">' +
          getIconSvg('close') +
        '</button>' +
      '</div>' +
      '<div class="ghs-sheet-body">' +
        '<div class="ghs-qr-stage">' +
          '<div class="ghs-qr-frame">' +
            '<canvas width="440" height="440" style="width:220px;height:220px;display:block;" role="img" aria-label="QR code for ' + escapeHtml(targetUrl) + '" data-qr-canvas></canvas>' +
          '</div>' +
          '<div class="ghs-url-box">' + escapeHtml(targetUrl) + '</div>' +
        '</div>' +
      '</div>' +
      '<div class="ghs-sheet-footer">' +
        '<div class="ghs-sheet-footer-group">' +
          '<button type="button" class="ghs-btn ghs-btn-secondary" data-qr-copy>' +
            getIconSvg('copy') +
            '<span>Copy Link</span>' +
          '</button>' +
          '<a class="ghs-btn ghs-btn-secondary" href="' + escapeHtml(targetUrl) + '" target="_blank" rel="noopener noreferrer">' +
            getIconSvg('external') +
            '<span>Open Link</span>' +
          '</a>' +
        '</div>' +
        '<button type="button" class="ghs-btn ghs-btn-primary" data-ghs-sheet-close>Done</button>' +
      '</div>';

    var mounted = mountSheet({
      sizeClass: 'ghs-sheet-sm',
      role: 'dialog',
      html: html,
      initialFocusSelector: '[data-qr-copy]'
    });
    if (!mounted) return;

    var sheet = mounted.sheet;
    var canvas = sheet.querySelector('[data-qr-canvas]');
    getApi().loadScript('qr').then(function () {
      if (!state.isOpen || state.requestSeq !== mounted.requestId) return;
      if (!renderHighDpiQrCanvas(canvas, targetUrl)) throw new Error('Could not draw QR code');
    }).catch(function () {
      if (!state.isOpen || state.requestSeq !== mounted.requestId) return;
      var fallbackNote = document.createElement('div');
      fallbackNote.style.cssText = 'width:220px;padding:2rem 1rem;color:#1D1D1F;font-size:0.8125rem;text-align:center;';
      fallbackNote.textContent = 'QR code unavailable. Use Copy Link below.';
      canvas.parentNode.replaceChild(fallbackNote, canvas);
    });

    var copyBtn = sheet.querySelector('[data-qr-copy]');
    if (copyBtn) {
      copyBtn.addEventListener('click', function () {
        copyLinkAction(targetUrl, copyBtn);
      });
    }
  }

  // ---------------------------------------------------------------------------
  // 6. iOS Bottom Mobile Row Action Sheet (`openMobileActions`)
  // ---------------------------------------------------------------------------

  function openMobileActions(fileObj, context) {
    if (!fileObj || !fileObj.name) return;
    var ctx = context || {};
    var isDir = fileObj.type === 'dir';
    var displayName = isDir ? fileObj.name : getBasename(fileObj.name);
    var iconMeta = getFileIconMeta(fileObj);
    var itemUrl = resolveItemUrl(fileObj, ctx);
    var downloadUrl = isDir
      ? resolveArchiveUrl(fileObj, ctx, itemUrl)
      : resolveDownloadUrl(fileObj, ctx, itemUrl);
    var shareUrl = toAbsoluteUrl(itemUrl);
    var installable = !isDir && isInstallableFile(fileObj.name);
    var installUrl = installable ? resolveInstallUrl(fileObj, ctx, itemUrl) : '';
    var qrTargetUrl = installable ? installUrl : shareUrl;
    var canDelete = Boolean(ctx.auth && ctx.auth.delete);

    var subtitle = (isDir ? 'Folder' : iconMeta.kindLabel) + ' · ' + formatBytes(fileObj.size);

    var actionsHtml =
      '<button type="button" class="ghs-action-item" data-act="quicklook">' +
        getIconSvg('quicklook') +
        '<span>Quick Look</span>' +
      '</button>' +
      (installable
        ? (
          '<a class="ghs-action-item" href="' + escapeHtml(installUrl) + '" data-act="install">' +
            getIconSvg('install') +
            '<span>Install</span>' +
          '</a>'
        )
        : '') +
      '<a class="ghs-action-item" href="' + escapeHtml(downloadUrl) + '"' + (isDir ? '' : ' download') + ' data-act="download">' +
        getIconSvg(isDir ? 'archive' : 'download') +
        '<span>' + (isDir ? 'Download ZIP' : 'Download') + '</span>' +
      '</a>' +
      '<button type="button" class="ghs-action-item" data-act="copy">' +
        getIconSvg('copy') +
        '<span>Copy Link</span>' +
      '</button>' +
      '<button type="button" class="ghs-action-item" data-act="qrcode">' +
        getIconSvg('qrcode') +
        '<span>QR Code</span>' +
      '</button>' +
      (canDelete
        ? (
          '<button type="button" class="ghs-action-item is-danger" data-act="delete">' +
            getIconSvg('trash') +
            '<span>Delete</span>' +
          '</button>'
        )
        : '');

    var html =
      '<div class="ghs-sheet-grabber" aria-hidden="true"></div>' +
      '<div class="ghs-sheet-header">' +
        '<div class="ghs-sheet-heading">' +
          '<span class="ghs-file-icon ' + escapeHtml(iconMeta.categoryClass) + '" aria-hidden="true">' +
            iconMeta.iconSvg +
          '</span>' +
          '<div class="ghs-sheet-heading-text">' +
            '<h2 id="ghs-sheet-title" class="ghs-sheet-title">' + escapeHtml(displayName) + '</h2>' +
            '<p class="ghs-sheet-subtitle">' + escapeHtml(subtitle) + '</p>' +
          '</div>' +
        '</div>' +
      '</div>' +
      '<div class="ghs-sheet-body">' +
        '<div class="ghs-action-list">' + actionsHtml + '</div>' +
      '</div>' +
      '<div class="ghs-sheet-footer">' +
        '<button type="button" class="ghs-btn ghs-btn-secondary" style="width:100%;min-height:48px;" data-ghs-sheet-close>Cancel</button>' +
      '</div>';

    var mounted = mountSheet({
      sizeClass: 'ghs-sheet-action',
      role: 'dialog',
      html: html,
      initialFocusSelector: '.ghs-action-item'
    });
    if (!mounted) return;

    var sheet = mounted.sheet;

    var qlBtn = sheet.querySelector('[data-act="quicklook"]');
    if (qlBtn) {
      qlBtn.addEventListener('click', function () {
        openQuickLook(fileObj, ctx);
      });
    }

    var installLink = sheet.querySelector('[data-act="install"]');
    if (installLink) {
      installLink.addEventListener('click', function () {
        closeAll();
      });
    }

    var downloadLink = sheet.querySelector('[data-act="download"]');
    if (downloadLink) {
      downloadLink.addEventListener('click', function () {
        closeAll();
      });
    }

    var copyBtn = sheet.querySelector('[data-act="copy"]');
    if (copyBtn) {
      copyBtn.addEventListener('click', function () {
        copyLinkAction(shareUrl, copyBtn);
        closeAll();
      });
    }

    var qrBtn = sheet.querySelector('[data-act="qrcode"]');
    if (qrBtn) {
      qrBtn.addEventListener('click', function () {
        openQRCode({
          title: displayName,
          subtitle: installable
            ? 'Scan with phone camera to install'
            : (isDir ? 'Scan to open folder on phone' : iconMeta.kindLabel),
          url: qrTargetUrl,
          isInstallable: installable,
          fileType: isDir ? 'dir' : getExtension(fileObj.name)
        });
      });
    }

    var delBtn = sheet.querySelector('[data-act="delete"]');
    if (delBtn) {
      delBtn.addEventListener('click', function () {
        openDeleteConfirm(fileObj, itemUrl, ctx.onDeleted);
      });
    }
  }

  // ---------------------------------------------------------------------------
  // Export Public Module Interface
  // ---------------------------------------------------------------------------

  window.GHS.sheets = {
    init: init,
    openQuickLook: openQuickLook,
    openUpload: openUpload,
    openNewFolder: openNewFolder,
    openDeleteConfirm: openDeleteConfirm,
    openQRCode: openQRCode,
    openMobileActions: openMobileActions,
    closeAll: closeAll,
    isOpen: isOpen
  };
})();
