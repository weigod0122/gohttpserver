/*!
 * GoHTTPServer — Core File Browser Engine, Toast Notifications & Keyboard Navigation
 * Exposes window.GHS.toast and window.GHS.app
 */
(function (root) {
  'use strict';

  var GHS = root.GHS = root.GHS || {};

  function escapeHtml(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function decodeSafe(seg) {
    try {
      return decodeURIComponent(seg);
    } catch (e) {
      return seg;
    }
  }

  function getSessionFlag(key, fallback) {
    try {
      if (root.sessionStorage) {
        var val = root.sessionStorage.getItem(key);
        if (val !== null) {
          return val;
        }
      }
    } catch (e) {}
    return fallback;
  }

  function setSessionFlag(key, val) {
    try {
      if (root.sessionStorage) {
        root.sessionStorage.setItem(key, val);
      }
    } catch (e) {}
  }

  function getFileExtension(name) {
    var clean = String(name || '').replace(/\/+$/, '');
    var base = clean.split('/').pop() || '';
    var dot = base.lastIndexOf('.');
    return dot > 0 && dot < base.length - 1 ? base.slice(dot + 1).toLowerCase() : '';
  }

  function isHiddenName(name) {
    var parts = String(name || '').split('/').filter(Boolean);
    for (var i = 0; i < parts.length; i++) {
      if (parts[i].charAt(0) === '.') {
        return true;
      }
    }
    return false;
  }

  /* ------------------------------------------------------------------------
   * Accessible Toast System (window.GHS.toast)
   * ------------------------------------------------------------------------ */
  var TOAST_DURATION_MS = 4000;

  function ensureToastContainer() {
    if (typeof document === 'undefined') {
      return null;
    }
    var container = document.getElementById('ghs-toast-container');
    if (!container && document.body) {
      container = document.createElement('div');
      container.id = 'ghs-toast-container';
      container.className = 'ghs-toast-container';
      container.setAttribute('aria-live', 'polite');
      container.setAttribute('aria-atomic', 'true');
      document.body.appendChild(container);
    }
    return container;
  }

  function showToast(message, type) {
    var container = ensureToastContainer();
    if (!container || !message) {
      return;
    }

    var kind = type === 'success' || type === 'error' ? type : 'info';
    var icons = GHS.icons;
    var iconName = kind === 'success' ? 'check' : kind === 'error' ? 'alert' : 'info';
    var iconSvg = icons ? icons.get(iconName) : '';
    var closeSvg = icons ? icons.get('close') : '×';

    var toast = document.createElement('div');
    toast.className = 'ghs-toast ghs-toast-' + kind + ' is-' + kind;
    toast.setAttribute('data-type', kind);
    toast.setAttribute('role', kind === 'error' ? 'alert' : 'status');

    toast.innerHTML =
      '<span class="ghs-toast-icon" aria-hidden="true">' + iconSvg + '</span>' +
      '<span class="ghs-toast-message">' + escapeHtml(message) + '</span>' +
      '<button type="button" class="ghs-btn ghs-btn-ghost ghs-btn-icon ghs-toast-close" ' +
      'aria-label="Dismiss notification" title="Dismiss">' + closeSvg + '</button>';

    var dismissed = false;
    var timerId = null;

    function dismiss() {
      if (dismissed) {
        return;
      }
      dismissed = true;
      if (timerId) {
        clearTimeout(timerId);
        timerId = null;
      }
      toast.classList.add('is-leaving');
      setTimeout(function () {
        if (toast.parentNode) {
          toast.parentNode.removeChild(toast);
        }
      }, 180);
    }

    function startTimer() {
      if (dismissed) {
        return;
      }
      if (timerId) {
        clearTimeout(timerId);
      }
      timerId = setTimeout(dismiss, TOAST_DURATION_MS);
    }

    function pauseTimer() {
      if (timerId) {
        clearTimeout(timerId);
        timerId = null;
      }
    }

    var closeBtn = toast.querySelector('.ghs-toast-close');
    if (closeBtn) {
      closeBtn.addEventListener('click', dismiss);
    }
    toast.addEventListener('mouseenter', pauseTimer);
    toast.addEventListener('mouseleave', startTimer);
    toast.addEventListener('focusin', pauseTimer);
    toast.addEventListener('focusout', startTimer);

    while (container.children.length >= 4) {
      container.removeChild(container.firstElementChild);
    }

    container.appendChild(toast);
    startTimer();
  }

  GHS.toast = {
    show: showToast
  };

  /* ------------------------------------------------------------------------
   * Core Application State & Engine (window.GHS.app)
   * ------------------------------------------------------------------------ */
  var naturalCollator =
    typeof Intl !== 'undefined' && Intl.Collator
      ? new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })
      : null;

  function compareNames(aName, bName) {
    if (naturalCollator) {
      return naturalCollator.compare(aName, bName);
    }
    return String(aName).localeCompare(String(bName), undefined, { sensitivity: 'base' });
  }

  var state = {
    dirPathname: '/',
    filePathname: '',
    searchQuery: '',
    files: [],
    visibleFiles: [],
    auth: { upload: false, delete: false },
    showHidden: false,
    sortField: 'name',
    sortAsc: true,
    relativeTime: false,
    selectedIndex: -1,
    page: 0,
    searchOffsets: [0],
    hasMore: false,
    nextOffset: 0,
    user: null,
    version: '',
    standaloneMode: false,
    loading: false,
    error: null
  };

  var dom = {};
  var requestSeq = 0;
  var readmeSeq = 0;
  var pageSize = 100;
  var searchDebounceTimer = null;
  var initialized = false;

  function cacheDom() {
    if (typeof document === 'undefined') {
      return;
    }
    dom.toolbar = document.querySelector('.ghs-toolbar');
    dom.options = document.getElementById('ghs-options');
    dom.btnMore = document.getElementById('ghs-btn-more');
    dom.sortSelect = document.getElementById('ghs-sort');
    dom.pager = document.getElementById('ghs-pager');
    dom.brandLink = document.getElementById('ghs-brand-link');
    dom.searchForm = document.getElementById('ghs-search-form');
    dom.searchInput = document.getElementById('ghs-search-input');
    dom.searchClear = document.getElementById('ghs-search-clear');
    dom.searchKbd = dom.searchForm ? dom.searchForm.querySelector('.ghs-search-kbd') : null;
    dom.btnUpload = document.getElementById('ghs-btn-upload');
    dom.btnMkdir = document.getElementById('ghs-btn-mkdir');
    dom.btnHidden = document.getElementById('ghs-btn-hidden');
    dom.btnPhoneQr = document.getElementById('ghs-btn-phone-qr');
    dom.authSlot = document.getElementById('ghs-auth-slot');
    dom.contextBar = document.getElementById('ghs-context-bar');
    dom.pathbar = document.getElementById('ghs-pathbar');
    dom.summaryCount = document.getElementById('ghs-summary-count');
    dom.browserSection = document.getElementById('ghs-browser-section');
    dom.tableContainer = document.getElementById('ghs-table-container');
    dom.stateContainer = document.getElementById('ghs-state-container');
    dom.standaloneSection = document.getElementById('ghs-standalone-section');
    dom.readmeSection = document.getElementById('ghs-readme-section');
    dom.versionLabel = document.getElementById('ghs-version-label');

    if (dom.browserSection) {
      dom.browserSection.classList.add('ghs-browser-card');
    }
    if (dom.tableContainer) {
      dom.tableContainer.classList.add('ghs-table-wrap');
    }
  }

  function hydrateStaticButtonIcons() {
    var icons = GHS.icons;
    if (!icons) {
      return;
    }
    dom.btnMore.innerHTML = icons.get('more');
    if (dom.btnUpload && !dom.btnUpload.querySelector('svg')) {
      var upText = dom.btnUpload.textContent.trim() || 'Upload';
      dom.btnUpload.innerHTML = icons.get('upload') + '<span>' + escapeHtml(upText) + '</span>';
    }
    if (dom.btnMkdir && !dom.btnMkdir.querySelector('svg')) {
      var mkText = dom.btnMkdir.textContent.trim() || 'New Folder';
      dom.btnMkdir.innerHTML = icons.get('folder-plus') + '<span>' + escapeHtml(mkText) + '</span>';
    }
    if (dom.btnPhoneQr && !dom.btnPhoneQr.querySelector('svg')) {
      var qrText = dom.btnPhoneQr.textContent.trim() || 'Phone QR';
      dom.btnPhoneQr.innerHTML = icons.get('qrcode') + '<span>' + escapeHtml(qrText) + '</span>';
    }
    if (dom.searchClear) {
      if (!dom.searchClear.querySelector('svg')) {
        dom.searchClear.innerHTML = icons.get('x-circle');
      }
      if (!dom.searchClear.getAttribute('aria-label')) {
        dom.searchClear.setAttribute('aria-label', 'Clear search');
      }
      if (!dom.searchClear.getAttribute('title')) {
        dom.searchClear.setAttribute('title', 'Clear search');
      }
    }
    syncHiddenButtonAppearance();
  }

  function syncHiddenButtonAppearance() {
    if (!dom.btnHidden || !GHS.icons) {
      return;
    }
    dom.btnHidden.setAttribute('aria-pressed', state.showHidden ? 'true' : 'false');
    dom.btnHidden.classList.toggle('is-active', state.showHidden);
    var desiredSvg = GHS.icons.get(state.showHidden ? 'eye' : 'eye-off');
    var existingSvg = dom.btnHidden.querySelector('svg');
    if (existingSvg) {
      var temp = document.createElement('span');
      temp.innerHTML = desiredSvg;
      if (temp.firstElementChild) {
        existingSvg.parentNode.replaceChild(temp.firstElementChild, existingSvg);
      }
    } else {
      var label = dom.btnHidden.textContent.trim() || 'Hidden Files';
      dom.btnHidden.innerHTML = desiredSvg + '<span>' + escapeHtml(label) + '</span>';
    }
  }

  function syncToolbarControls() {
    var canMutate = Boolean(state.auth && state.auth.upload) && !state.standaloneMode;
    if (dom.btnUpload) {
      dom.btnUpload.hidden = !canMutate;
    }
    if (dom.btnMkdir) {
      dom.btnMkdir.hidden = !canMutate;
    }
    if (dom.btnHidden) {
      dom.btnHidden.hidden = state.standaloneMode;
    }
    dom.sortSelect.parentElement.hidden = state.standaloneMode;
    dom.sortSelect.disabled = state.loading || Boolean(state.error);
    dom.sortSelect.value = state.sortField + (state.sortAsc ? '-asc' : '-desc');
    syncHiddenButtonAppearance();
  }

  function syncSearchClearButton() {
    if (!dom.searchInput) {
      return;
    }
    var hasText = dom.searchInput.value.length > 0;
    if (dom.searchClear) {
      dom.searchClear.hidden = !hasText;
    }
    if (dom.searchKbd) {
      dom.searchKbd.hidden = hasText;
    }
  }

  function parseLocationIntoState() {
    var api = GHS.api;
    var loc = root.location || { pathname: '/', search: '' };
    var params = typeof URLSearchParams !== 'undefined'
      ? new URLSearchParams(loc.search || '')
      : null;

    var rawParam = params ? params.get('raw') : null;
    var searchParam = params ? (params.get('search') || '') : '';

    state.standaloneMode = rawParam === 'false';
    state.searchQuery = state.standaloneMode ? '' : searchParam.trim();

    if (state.standaloneMode) {
      state.filePathname = loc.pathname || '/';
      state.dirPathname = getParentDirPathname(state.filePathname);
    } else {
      state.filePathname = '';
      state.dirPathname = api ? api.buildItemUrl(loc.pathname || '/', '') : (loc.pathname || '/');
    }

    if (dom.searchInput) dom.searchInput.value = state.searchQuery;
    syncSearchClearButton();
  }

  function getParentDirPathname(pathname) {
    var api = GHS.api;
    var stripped = api ? api.stripPrefix(pathname || '/') : String(pathname || '/');
    var segments = stripped.split('/').filter(Boolean);
    if (segments.length <= 1) {
      return api ? api.buildItemUrl('/', '') : '/';
    }
    var parentDecoded = segments.slice(0, -1).map(decodeSafe).join('/');
    return api ? api.buildItemUrl('/', parentDecoded) + '/' : '/' + parentDecoded + '/';
  }

  function getCurrentContextTitle() {
    var api = GHS.api;
    var target = state.standaloneMode ? state.filePathname : state.dirPathname;
    var stripped = api ? api.stripPrefix(target) : target;
    var segs = stripped.split('/').filter(Boolean);
    if (segs.length === 0) {
      return (GHS.config && GHS.config.title) ? GHS.config.title : 'Home';
    }
    return decodeSafe(segs[segs.length - 1]);
  }

  /* ------------------------------------------------------------------------
   * Path Bar & Summary Count Rendering
   * ------------------------------------------------------------------------ */
  function renderPathBar() {
    if (!dom.pathbar || !GHS.api || !GHS.icons) {
      return;
    }
    var api = GHS.api;
    var icons = GHS.icons;
    var targetPath = state.standaloneMode ? state.filePathname : state.dirPathname;
    var stripped = api.stripPrefix(targetPath);
    var segments = stripped.split('/').filter(Boolean);
    var rootHref = api.buildItemUrl('/', '');
    var rootTitle = (GHS.config && GHS.config.title) ? GHS.config.title : 'Home';

    var html = '<ol class="ghs-path-list">';

    if (segments.length === 0) {
      html +=
        '<li class="ghs-path-item">' +
        '<span class="ghs-path-current" aria-current="page">' +
        icons.get('home') +
        '<span>' + escapeHtml(rootTitle) + '</span>' +
        '</span>' +
        '</li>';
    } else {
      html +=
        '<li class="ghs-path-item">' +
        '<a class="ghs-path-link" href="' + escapeHtml(rootHref) + '" data-path-nav="' + escapeHtml(rootHref) + '">' +
        icons.get('home') +
        '<span>' + escapeHtml(rootTitle) + '</span>' +
        '</a>' +
        '</li>';

      var accDecoded = [];
      for (var i = 0; i < segments.length; i++) {
        var decodedSeg = decodeSafe(segments[i]);
        accDecoded.push(decodedSeg);
        var isLast = i === segments.length - 1;
        var segDisplay = api.middleEllipsis(decodedSeg, 34);
        var sepHtml = '<span class="ghs-path-sep" aria-hidden="true">' + icons.get('chevron-right') + '</span>';

        if (isLast) {
          html +=
            '<li class="ghs-path-item">' +
            sepHtml +
            '<span class="ghs-path-current" aria-current="page" title="' + escapeHtml(decodedSeg) + '">' +
            escapeHtml(segDisplay) +
            '</span>' +
            '</li>';
        } else {
          var segHref = api.buildItemUrl('/', accDecoded.join('/')) + '/';
          html +=
            '<li class="ghs-path-item">' +
            sepHtml +
            '<a class="ghs-path-link" href="' + escapeHtml(segHref) + '" data-path-nav="' + escapeHtml(segHref) + '" title="' + escapeHtml(decodedSeg) + '">' +
            escapeHtml(segDisplay) +
            '</a>' +
            '</li>';
        }
      }
    }

    html += '</ol>';
    dom.pathbar.innerHTML = html;

    var titleSuffix = (GHS.config && GHS.config.title) ? GHS.config.title : 'GoHTTPServer';
    if (typeof document !== 'undefined') {
      if (segments.length === 0) {
        document.title = titleSuffix;
      } else {
        document.title = decodeSafe(segments[segments.length - 1]) + ' — ' + titleSuffix;
      }
    }
  }

  function renderSummaryCount(customText) {
    if (!dom.summaryCount) {
      return;
    }
    if (typeof customText === 'string') {
      dom.summaryCount.textContent = customText;
      return;
    }
    if (state.loading && state.files.length === 0) {
      dom.summaryCount.textContent = 'Loading…';
      return;
    }
    if (state.error) {
      dom.summaryCount.textContent = '';
      return;
    }

    var visibleCount = state.visibleFiles.length;
    var hiddenCount = Math.max(0, state.files.length - visibleCount);
    var timeToggleHtml =
      visibleCount > 0
        ? ' <button type="button" class="ghs-btn ghs-btn-ghost ghs-btn-sm ghs-time-toggle" ' +
          'data-summary-action="toggle-time" aria-pressed="' + (state.relativeTime ? 'true' : 'false') + '" ' +
          'title="Switch between relative and exact modification dates">' +
          (state.relativeTime ? 'Relative Time' : 'Exact Date') +
          '</button>'
        : '';

    if (state.searchQuery) {
      var start = state.searchOffsets[state.searchOffsets.length - 1];
      var results = visibleCount + (visibleCount === 1 ? ' result' : ' results');
      if (visibleCount && (start || state.hasMore)) {
        results = 'Results ' + (start + 1) + '–' + (start + visibleCount) +
          (state.hasMore ? ' (more available)' : '');
      }
      var hiddenNote = !state.showHidden && hiddenCount > 0 ? ' (' + hiddenCount + ' hidden)' : '';
      dom.summaryCount.innerHTML =
        '<span>' + results + ' for “' + escapeHtml(state.searchQuery) + '”' + escapeHtml(hiddenNote) + '</span> ' +
        '<button type="button" class="ghs-btn ghs-btn-ghost ghs-btn-sm" data-summary-action="clear-search">' +
        'Clear Search' +
        '</button>' +
        timeToggleHtml;
      return;
    }

    var itemWord = visibleCount === 1 ? 'item' : 'items';
    var hiddenSuffix = !state.showHidden && hiddenCount > 0 ? ' · ' + hiddenCount + ' hidden' : '';
    dom.summaryCount.innerHTML =
      '<span>' + visibleCount + ' ' + itemWord + escapeHtml(hiddenSuffix) + '</span>' +
      timeToggleHtml;
  }

  /* ------------------------------------------------------------------------
   * Sorting, Filtering & Table Rendering
   * ------------------------------------------------------------------------ */
  function computeVisibleFiles() {
    // The server filters and sorts the entire search before taking this page.
    if (state.searchQuery) {
      state.visibleFiles = state.files;
      return;
    }
    var selected = state.visibleFiles[state.selectedIndex];
    var filtered = state.files.filter(function (f) {
      if (!f || !f.name) {
        return false;
      }
      if (!state.showHidden && isHiddenName(f.name)) {
        return false;
      }
      return true;
    });

    var field = state.sortField;
    var dirFactor = state.sortAsc ? 1 : -1;

    filtered.sort(function (a, b) {
      var aDir = a.type === 'dir';
      var bDir = b.type === 'dir';
      if (aDir !== bDir) {
        return aDir ? -1 : 1;
      }

      var cmp = 0;
      if (field === 'size') {
        cmp = (Number(a.size) || 0) - (Number(b.size) || 0);
      } else if (field === 'mtime') {
        cmp = (Number(a.mtime) || 0) - (Number(b.mtime) || 0);
      } else {
        cmp = compareNames(a.name, b.name);
      }

      if (cmp === 0) {
        cmp = compareNames(a.name, b.name);
      }
      return cmp * dirFactor;
    });

    state.visibleFiles = filtered;
    // Sorting and filtering may move the selected path to a different page.
    state.selectedIndex = selected
      ? filtered.findIndex(function (file) { return file.url === selected.url; })
      : -1;
    if (state.selectedIndex >= 0) state.page = Math.floor(state.selectedIndex / pageSize);
    state.page = Math.max(0, Math.min(state.page, Math.ceil(filtered.length / pageSize) - 1));
  }

  function sortBy(field, ascending) {
    state.sortAsc = ascending === undefined
      ? (state.sortField === field ? !state.sortAsc : field === 'name')
      : ascending;
    state.sortField = field;
    state.page = 0;
    setSessionFlag('ghs.sortField', field);
    setSessionFlag('ghs.sortAsc', state.sortAsc ? '1' : '0');
    if (state.searchQuery) {
      var restoreFocus = document.activeElement.matches('[data-sort]');
      var loading = loadDirectory();
      var seq = requestSeq;
      return loading.then(function () {
        if (!restoreFocus || seq !== requestSeq || document.activeElement !== document.body) return;
        var button = dom.tableContainer.querySelector('[data-sort="' + field + '"]');
        if (button) button.focus({ preventScroll: true });
      });
    }
    syncToolbarControls();
    renderBrowserView();
  }

  function renderPager() {
    var searching = Boolean(state.searchQuery);
    var pages = Math.ceil(state.visibleFiles.length / pageSize);
    var page = searching ? state.searchOffsets.length - 1 : state.page;
    var hasNext = searching ? state.hasMore : page + 1 < pages;
    dom.pager.hidden = !page && !hasNext;
    if (dom.pager.hidden) {
      dom.pager.innerHTML = '';
      return;
    }
    var label = searching
      ? '<span role="status">Page ' + (page + 1) + '</span>'
      : '<label>Page <input type="number" inputmode="numeric" min="1" max="' + pages +
        '" value="' + (page + 1) + '" aria-label="Go to page"> of ' + pages + '</label>';
    dom.pager.innerHTML =
      '<button class="ghs-btn ghs-btn-secondary" type="button" data-page="prev"' +
      (page ? '' : ' disabled') + '>Previous</button>' + label +
      '<button class="ghs-btn ghs-btn-secondary" type="button" data-page="next"' +
      (hasNext ? '' : ' disabled') + '>Next</button>';
  }

  function changePage(nextPage) {
    if (state.loading || state.error) return;
    if (state.searchQuery) {
      var offsets = state.searchOffsets.slice();
      if (nextPage >= offsets.length && state.hasMore) offsets.push(state.nextOffset);
      else if (offsets.length > 1) offsets.pop();
      else return;
      loadDirectory(offsets, true);
    } else {
      state.page = nextPage;
      state.selectedIndex = -1;
      renderBrowserView();
      setSelectedIndex(state.page * pageSize, true);
    }
  }

  function buildSortHeaderCell(field, label, cellClass) {
    var isSorted = state.sortField === field;
    var ariaSort = isSorted ? (state.sortAsc ? 'ascending' : 'descending') : 'none';
    var arrowHtml = '';
    if (isSorted && GHS.icons) {
      arrowHtml = GHS.icons.get(state.sortAsc ? 'arrow-up' : 'arrow-down');
    }
    return (
      '<th scope="col" class="' + cellClass + '" aria-sort="' + ariaSort + '">' +
      '<button type="button" class="ghs-th-sort' + (isSorted ? ' is-sorted' : '') + '" data-sort="' + field + '">' +
      '<span>' + escapeHtml(label) + '</span>' +
      '<span class="ghs-sort-arrow" aria-hidden="true">' + arrowHtml + '</span>' +
      '</button>' +
      '</th>'
    );
  }

  function renderBrowserView() {
    if (!dom.browserSection || !dom.tableContainer || !dom.stateContainer) {
      return;
    }

    if (state.loading) return;
    if (state.standaloneMode) {
      dom.browserSection.hidden = true;
      return;
    }
    dom.browserSection.hidden = false;

    if (state.error) {
      dom.tableContainer.hidden = true;
      dom.tableContainer.innerHTML = '';
      dom.stateContainer.hidden = false;
      renderErrorState(state.error);
      renderSummaryCount();
      return;
    }

    computeVisibleFiles();
    renderSummaryCount();
    renderPager();

    if (state.visibleFiles.length === 0) {
      dom.tableContainer.hidden = true;
      dom.tableContainer.innerHTML = '';
      dom.stateContainer.hidden = false;
      renderEmptyState();
      return;
    }

    dom.stateContainer.hidden = true;
    dom.stateContainer.innerHTML = '';
    dom.tableContainer.hidden = false;

    var api = GHS.api;
    var icons = GHS.icons;
    var canDelete = Boolean(state.auth && state.auth.delete);
    var inSearch = Boolean(state.searchQuery);

    var tbody = dom.tableContainer.querySelector('tbody');
    if (!tbody) {
      dom.tableContainer.innerHTML =
        '<table class="ghs-table" aria-label="Files and folders">' +
        '<thead><tr>' +
        buildSortHeaderCell('name', 'Name', 'ghs-cell-name') +
        buildSortHeaderCell('size', 'Size', 'ghs-cell-size') +
        buildSortHeaderCell('mtime', 'Modified', 'ghs-cell-mtime') +
        '<th scope="col" class="ghs-cell-actions">Actions</th>' +
        '</tr></thead><tbody></tbody></table>';
      tbody = dom.tableContainer.querySelector('tbody');
    } else {
      dom.tableContainer.querySelectorAll('[data-sort]').forEach(function (button) {
        var active = button.dataset.sort === state.sortField;
        button.classList.toggle('is-sorted', active);
        button.parentNode.setAttribute('aria-sort', active ? (state.sortAsc ? 'ascending' : 'descending') : 'none');
        button.querySelector('.ghs-sort-arrow').innerHTML = active
          ? icons.get(state.sortAsc ? 'arrow-up' : 'arrow-down') : '';
      });
    }

    var rowsHtml = [];
    var start = state.page * pageSize;
    var end = Math.min(start + pageSize, state.visibleFiles.length);
    for (var i = start; i < end; i++) {
      var f = state.visibleFiles[i];
      var isDir = f.type === 'dir';
      var isSelected = i === state.selectedIndex;
      var iconInfo = icons.forFile(f);
      var rawName = String(f.name || '');
      var escName = escapeHtml(rawName);
      var displayName = escapeHtml(api.middleEllipsis(rawName, 58));

      var itemUrl = f.url;
      var openHref = isDir ? (itemUrl.slice(-1) === '/' ? itemUrl : itemUrl + '/') : itemUrl;
      var sizeLabel = isDir
        ? (Number(f.size) > 0 ? api.formatBytes(f.size) : '—')
        : api.formatBytes(f.size);
      var exactTime = api.formatTime(f.mtime, false);
      var displayTime = api.formatTime(f.mtime, state.relativeTime);
      var submeta = escapeHtml(sizeLabel + ' · ' + displayTime);

      var parentJumpHtml = '';
      if (inSearch && rawName.indexOf('/') !== -1) {
        parentJumpHtml =
          '<button type="button" class="ghs-btn ghs-btn-ghost ghs-btn-icon ghs-parent-jump" ' +
          'data-action="parent-jump" data-index="' + i + '" ' +
          'title="Open Containing Folder" aria-label="Open containing folder">' +
          icons.get('folder-up') +
          '</button>';
      }

      var desktopActionsHtml = '';
      if (isDir) {
        var archiveUrl = api.buildArchiveUrl(state.dirPathname, rawName);
        desktopActionsHtml =
          '<button type="button" class="ghs-btn ghs-btn-ghost ghs-btn-icon" ' +
          'data-action="quicklook" data-index="' + i + '" ' +
          'title="Get Info" aria-label="Get info for ' + escName + '">' +
          icons.get('info') +
          '</button>' +
          '<a class="ghs-btn ghs-btn-ghost ghs-btn-icon" href="' + escapeHtml(archiveUrl) + '" ' +
          'title="Download ZIP Archive" aria-label="Download ZIP archive of ' + escName + '">' +
          icons.get('archive') +
          '</a>' +
          '<button type="button" class="ghs-btn ghs-btn-ghost ghs-btn-icon" ' +
          'data-action="copy-link" data-index="' + i + '" ' +
          'title="Copy Link" aria-label="Copy link to ' + escName + '">' +
          icons.get('copy') +
          '</button>';
      } else {
        var downloadUrl = api.buildDownloadUrl(state.dirPathname, rawName);
        var installable = api.isMobileInstallable(rawName);
        desktopActionsHtml =
          '<button type="button" class="ghs-btn ghs-btn-ghost ghs-btn-icon" ' +
          'data-action="quicklook" data-index="' + i + '" ' +
          'title="Quick Look (Space)" aria-label="Quick Look ' + escName + '">' +
          icons.get('quicklook') +
          '</button>' +
          '<a class="ghs-btn ghs-btn-ghost ghs-btn-icon" href="' + escapeHtml(downloadUrl) + '" download ' +
          'title="Download" aria-label="Download ' + escName + '">' +
          icons.get('download') +
          '</a>' +
          '<button type="button" class="ghs-btn ghs-btn-ghost ghs-btn-icon" ' +
          'data-action="copy-link" data-index="' + i + '" ' +
          'title="Copy Link" aria-label="Copy link to ' + escName + '">' +
          icons.get('copy') +
          '</button>' +
          '<button type="button" class="ghs-btn ghs-btn-ghost ghs-btn-icon" ' +
          'data-action="qrcode" data-index="' + i + '" ' +
          'title="' + (installable ? 'Install on Device via QR Code' : 'Share QR Code') + '" ' +
          'aria-label="Show QR code for ' + escName + '">' +
          icons.get('qrcode') +
          '</button>';
      }

      if (canDelete) {
        desktopActionsHtml +=
          '<button type="button" class="ghs-btn ghs-btn-ghost ghs-btn-icon ghs-action-delete" ' +
          'data-action="delete" data-index="' + i + '" ' +
          'title="Delete (Hold Option to skip confirmation)" aria-label="Delete ' + escName + '">' +
          icons.get('trash') +
          '</button>';
      }

      var mobileActionsHtml = '';
      if (!isDir && api.isMobileInstallable(rawName)) {
        var mobileInstallUrl = api.buildInstallUrl(state.dirPathname, rawName);
        mobileActionsHtml +=
          '<a class="ghs-btn ghs-btn-primary ghs-btn-sm ghs-mobile-install" ' +
          'href="' + escapeHtml(mobileInstallUrl) + '" ' +
          'aria-label="Install ' + escName + '">' +
          icons.get('install') +
          '<span>Install</span>' +
          '</a>';
      }
      mobileActionsHtml +=
        '<button type="button" class="ghs-btn ghs-btn-ghost ghs-btn-icon ghs-mobile-more" ' +
        'data-action="mobile-more" data-index="' + i + '" ' +
        'title="More Actions" aria-label="More actions for ' + escName + '">' +
        icons.get('more') +
        '</button>';

      rowsHtml.push(
        '<tr class="ghs-row ' + (isDir ? 'is-dir' : 'is-file') + (isSelected ? ' is-selected' : '') + '" ' +
        'data-index="' + i + '" tabindex="-1" aria-selected="' + (isSelected ? 'true' : 'false') + '">' +
        '<td class="ghs-cell-name">' +
        '<a class="ghs-file-link" href="' + escapeHtml(openHref) + '" data-row-open="' + i + '">' +
        '<span class="ghs-file-icon ' + iconInfo.categoryClass + '" aria-hidden="true">' + iconInfo.iconSvg + '</span>' +
        '<span class="ghs-file-title-group">' +
        '<span class="ghs-file-name" title="' + escName + '">' + displayName + '</span>' +
        '<span class="ghs-file-submeta">' + submeta + '</span>' +
        '</span>' +
        '</a>' +
        parentJumpHtml +
        '</td>' +
        '<td class="ghs-cell-size">' + escapeHtml(sizeLabel) + '</td>' +
        '<td class="ghs-cell-mtime" title="' + escapeHtml(exactTime) + '">' + escapeHtml(displayTime) + '</td>' +
        '<td class="ghs-cell-actions">' +
        '<div class="ghs-row-actions">' + desktopActionsHtml + '</div>' +
        '<div class="ghs-mobile-actions">' + mobileActionsHtml + '</div>' +
        '</td>' +
        '</tr>'
      );
    }

    tbody.innerHTML = rowsHtml.join('');
  }

  function renderLoadingSkeleton() {
    if (!dom.stateContainer || !dom.tableContainer) {
      return;
    }
    dom.tableContainer.hidden = true;
    dom.stateContainer.hidden = false;
    var rows = '';
    for (var i = 0; i < 5; i++) {
      rows += '<div class="ghs-skeleton-row" aria-hidden="true"></div>';
    }
    dom.stateContainer.innerHTML =
      '<div class="ghs-state-box" role="status" aria-label="Loading folder contents">' +
      rows +
      '</div>';
  }

  function renderEmptyState() {
    if (!dom.stateContainer || !GHS.icons) {
      return;
    }
    var icons = GHS.icons;
    var hiddenTotal = state.files.length;

    if (state.searchQuery) {
      var hiddenHint =
        !state.showHidden && hiddenTotal > 0
          ? ' ' + hiddenTotal + ' hidden ' + (hiddenTotal === 1 ? 'item matches' : 'items match') + ' this search.'
          : '';
      var showHiddenSearchBtn =
        !state.showHidden && hiddenTotal > 0
          ? '<button type="button" class="ghs-btn ghs-btn-ghost" data-state-action="show-hidden">' +
            icons.get('eye') + '<span>Show Hidden Files</span></button>'
          : '';
      dom.stateContainer.innerHTML =
        '<div class="ghs-state-box">' +
        '<div class="ghs-state-icon" aria-hidden="true">' + icons.get('search') + '</div>' +
        '<h2 class="ghs-state-title">No Results for “' + escapeHtml(state.searchQuery) + '”</h2>' +
        '<p class="ghs-state-desc">Check the spelling or try a broader search term.' + escapeHtml(hiddenHint) + '</p>' +
        '<div class="ghs-state-actions">' +
        '<button type="button" class="ghs-btn ghs-btn-secondary" data-state-action="clear-search">Clear Search</button>' +
        showHiddenSearchBtn +
        '</div>' +
        '</div>';
      return;
    }

    var uploadActionsHtml = '';
    if (state.auth && state.auth.upload) {
      uploadActionsHtml =
        '<button type="button" class="ghs-btn ghs-btn-primary" data-state-action="upload">' +
        icons.get('upload') + '<span>Upload Files</span>' +
        '</button>' +
        '<button type="button" class="ghs-btn ghs-btn-secondary" data-state-action="mkdir">' +
        icons.get('folder-plus') + '<span>New Folder</span>' +
        '</button>';
    }

    if (!state.showHidden && hiddenTotal > 0) {
      dom.stateContainer.innerHTML =
        '<div class="ghs-state-box">' +
        '<div class="ghs-state-icon" aria-hidden="true">' + icons.get('eye-off') + '</div>' +
        '<h2 class="ghs-state-title">No Visible Items</h2>' +
        '<p class="ghs-state-desc">' +
        hiddenTotal + ' hidden ' + (hiddenTotal === 1 ? 'item is' : 'items are') + ' concealed in this folder.' +
        '</p>' +
        '<div class="ghs-state-actions">' +
        '<button type="button" class="ghs-btn ghs-btn-secondary" data-state-action="show-hidden">' +
        icons.get('eye') + '<span>Show Hidden Files</span>' +
        '</button>' +
        uploadActionsHtml +
        '</div>' +
        '</div>';
      return;
    }

    var desc = state.auth && state.auth.upload
      ? 'Upload files or create a new folder to add content here.'
      : 'There are no files or folders in this location.';

    dom.stateContainer.innerHTML =
      '<div class="ghs-state-box">' +
      '<div class="ghs-state-icon" aria-hidden="true">' + icons.get('folder') + '</div>' +
      '<h2 class="ghs-state-title">This Folder Is Empty</h2>' +
      '<p class="ghs-state-desc">' + escapeHtml(desc) + '</p>' +
      (uploadActionsHtml ? '<div class="ghs-state-actions">' + uploadActionsHtml + '</div>' : '') +
      '</div>';
  }

  function renderErrorState(errorMsg) {
    if (!dom.stateContainer || !GHS.icons || !GHS.api) {
      return;
    }
    var icons = GHS.icons;
    var atRoot = GHS.api.stripPrefix(state.dirPathname) === '/';
    var homeBtn = !atRoot
      ? '<button type="button" class="ghs-btn ghs-btn-secondary" data-state-action="go-home">' +
        icons.get('home') + '<span>Go to Home Folder</span></button>'
      : '';

    dom.stateContainer.innerHTML =
      '<div class="ghs-state-box" role="alert">' +
      '<div class="ghs-state-icon" aria-hidden="true">' + icons.get('alert') + '</div>' +
      '<h2 class="ghs-state-title">Unable to Load Folder</h2>' +
      '<p class="ghs-state-desc">' + escapeHtml(errorMsg) + '</p>' +
      '<div class="ghs-state-actions">' +
      '<button type="button" class="ghs-btn ghs-btn-primary" data-state-action="retry">Try Again</button>' +
      homeBtn +
      '</div>' +
      '</div>';
  }

  /* ------------------------------------------------------------------------
   * Inline README.md Document Card
   * ------------------------------------------------------------------------ */
  function updateInlineReadme() {
    var currentSeq = ++readmeSeq;
    if (!dom.readmeSection) {
      return;
    }

    if (state.standaloneMode || state.searchQuery || state.error) {
      dom.readmeSection.hidden = true;
      dom.readmeSection.innerHTML = '';
      return;
    }

    var readmeFile = null;
    for (var i = 0; i < state.files.length; i++) {
      var item = state.files[i];
      if (item && item.type === 'file' && String(item.name || '').toLowerCase() === 'readme.md') {
        readmeFile = item;
        break;
      }
    }

    if (!readmeFile) {
      dom.readmeSection.hidden = true;
      dom.readmeSection.innerHTML = '';
      return;
    }

    var readmeUrl = readmeFile.url;

    GHS.preview.render(readmeUrl, 'markdown', true)
      .then(function (safeHtml) {
        if (currentSeq !== readmeSeq || state.standaloneMode || state.searchQuery) {
          return;
        }
        dom.readmeSection.classList.add('ghs-readme-card');
        dom.readmeSection.innerHTML =
          '<div class="ghs-readme-header">' +
          '<h2 class="ghs-readme-title">' +
          GHS.icons.get('file-markdown') +
          '<span>' + escapeHtml(readmeFile.name) + '</span>' +
          '</h2>' +
          '</div>' +
          '<div class="ghs-readme-body">' + safeHtml + '</div>';
        dom.readmeSection.hidden = false;
      })
      .catch(function () {
        if (currentSeq === readmeSeq && dom.readmeSection) {
          dom.readmeSection.hidden = true;
          dom.readmeSection.innerHTML = '';
        }
      });
  }

  /* ------------------------------------------------------------------------
   * Standalone ?raw=false File Preview
   * ------------------------------------------------------------------------ */
  function loadStandalonePreview() {
    var seq = ++requestSeq;
    ++readmeSeq;

    if (dom.browserSection) {
      dom.browserSection.hidden = true;
    }
    if (dom.readmeSection) {
      dom.readmeSection.hidden = true;
      dom.readmeSection.innerHTML = '';
    }
    if (!dom.standaloneSection) {
      return Promise.resolve();
    }

    dom.standaloneSection.classList.add('ghs-standalone-preview');
    dom.standaloneSection.hidden = false;
    syncToolbarControls();
    renderPathBar();
    renderSummaryCount('Loading preview…');

    var rawFileUrl = state.filePathname;
    var parentDirUrl = state.dirPathname;
    var icons = GHS.icons;
    var api = GHS.api;

    dom.standaloneSection.innerHTML =
      '<div class="ghs-state-box" role="status" aria-label="Loading file preview">' +
      '<div class="ghs-skeleton-row" aria-hidden="true"></div>' +
      '<div class="ghs-skeleton-row" aria-hidden="true"></div>' +
      '</div>';

    return api.getFileInfo(rawFileUrl)
      .then(function (info) {
        if (seq !== requestSeq) {
          return;
        }
        var fileName = (info && info.name) || decodeSafe(rawFileUrl.split('/').filter(Boolean).pop() || 'File');
        var fileObj = {
          name: fileName,
          type: info && info.type === 'dir' ? 'dir' : 'file',
          size: info ? info.size : 0,
          mtime: info ? info.mtime : 0
        };
        var iconInfo = icons.forFile(fileObj);
        var kind = GHS.preview.kind(fileObj, info);
        var downloadUrl = rawFileUrl + (rawFileUrl.indexOf('?') === -1 ? '?' : '&') + 'download=true';
        var fullRawUrl = (root.location ? root.location.origin : '') + rawFileUrl;
        var summaryMeta = iconInfo.kindLabel + ' · ' + api.formatBytes(fileObj.size);
        if (fileObj.mtime) {
          summaryMeta += ' · ' + api.formatTime(fileObj.mtime, false);
        }
        renderSummaryCount(summaryMeta);

        var headerHtml =
          '<div class="ghs-readme-header ghs-standalone-header">' +
          '<div class="ghs-view-controls">' +
          '<a class="ghs-btn ghs-btn-secondary ghs-btn-sm" href="' + escapeHtml(parentDirUrl) + '" data-standalone-action="back">' +
          icons.get('chevron-left') + '<span>Back to Folder</span>' +
          '</a>' +
          '<h1 class="ghs-readme-title">' +
          iconInfo.iconSvg +
          '<span>' + escapeHtml(fileName) + '</span>' +
          '</h1>' +
          '</div>' +
          '<div class="ghs-view-controls">' +
          '<button type="button" class="ghs-btn ghs-btn-secondary ghs-btn-sm" data-standalone-action="copy" data-url="' + escapeHtml(fullRawUrl) + '">' +
          icons.get('copy') + '<span>Copy Link</span>' +
          '</button>' +
          '<a class="ghs-btn ghs-btn-primary ghs-btn-sm" href="' + escapeHtml(downloadUrl) + '" download>' +
          icons.get('download') + '<span>Download</span>' +
          '</a>' +
          '</div>' +
          '</div>';

        if (kind === 'image') {
          dom.standaloneSection.innerHTML =
            headerHtml +
            '<div class="ghs-readme-body">' +
            '<img src="' + escapeHtml(rawFileUrl) + '" alt="' + escapeHtml(fileName) + '" />' +
            '</div>';
          return;
        }

        if (kind === 'audio') {
          dom.standaloneSection.innerHTML =
            headerHtml +
            '<div class="ghs-readme-body">' +
            '<audio controls preload="metadata" src="' + escapeHtml(rawFileUrl) + '"></audio>' +
            '</div>';
          return;
        }

        if (kind === 'video') {
          dom.standaloneSection.innerHTML =
            headerHtml +
            '<div class="ghs-readme-body">' +
            '<video controls preload="metadata" playsinline src="' + escapeHtml(rawFileUrl) + '"></video>' +
            '</div>';
          return;
        }

        if (kind === 'pdf') {
          dom.standaloneSection.innerHTML =
            headerHtml +
            '<div class="ghs-readme-body">' +
            '<iframe src="' + escapeHtml(rawFileUrl) + '" title="' + escapeHtml(fileName) + '"></iframe>' +
            '</div>';
          return;
        }

        if (kind !== 'code' && kind !== 'markdown') {
          var extraRows = '';
          if (info && info.extra && info.extra.packageName) {
            var verName = (info.extra.version && info.extra.version.name) || '—';
            var verCode = (info.extra.version && info.extra.version.code != null) ? String(info.extra.version.code) : '—';
            extraRows =
              '<dl class="ghs-meta-grid">' +
              '<dt>Package</dt><dd>' + escapeHtml(info.extra.packageName) + '</dd>' +
              '<dt>Version</dt><dd>' + escapeHtml(verName + ' (' + verCode + ')') + '</dd>' +
              (info.extra.mainActivity
                ? '<dt>Main Activity</dt><dd>' + escapeHtml(info.extra.mainActivity) + '</dd>'
                : '') +
              '</dl>';
          }
          dom.standaloneSection.innerHTML =
            headerHtml +
            '<div class="ghs-readme-body">' +
            '<div class="ghs-state-box">' +
            '<div class="ghs-state-icon ' + iconInfo.categoryClass + '" aria-hidden="true">' + iconInfo.iconSvg + '</div>' +
            '<h2 class="ghs-state-title">' + escapeHtml(iconInfo.kindLabel) + '</h2>' +
            '<p class="ghs-state-desc">' + escapeHtml(api.formatBytes(fileObj.size)) + ' · Download to open on your device.</p>' +
            extraRows +
            '</div>' +
            '</div>';
          return;
        }

        return GHS.preview.render(rawFileUrl, kind).then(function (safeHtml) {
          if (seq !== requestSeq) {
            return;
          }
          dom.standaloneSection.innerHTML =
            headerHtml +
            '<div class="ghs-readme-body">' +
            safeHtml +
            '</div>';
        });
      })
      .catch(function (err) {
        if (seq !== requestSeq) {
          return;
        }
        renderSummaryCount('');
        dom.standaloneSection.innerHTML =
          '<div class="ghs-state-box" role="alert">' +
          '<div class="ghs-state-icon" aria-hidden="true">' + icons.get('alert') + '</div>' +
          '<h2 class="ghs-state-title">Unable to Preview File</h2>' +
          '<p class="ghs-state-desc">' + escapeHtml(err && err.message ? err.message : 'The file could not be loaded.') + '</p>' +
          '<div class="ghs-state-actions">' +
          '<a class="ghs-btn ghs-btn-primary" href="' + escapeHtml(parentDirUrl) + '" data-standalone-action="back">' +
          icons.get('chevron-left') + '<span>Back to Folder</span>' +
          '</a>' +
          '</div>' +
          '</div>';
      });
  }

  /* ------------------------------------------------------------------------
   * Directory Loading, Navigation & Actions
   * ------------------------------------------------------------------------ */
  function loadDirectory(offsets, focusFirst) {
    // Drop the old rows and permissions synchronously, before any async work.
    // A response can only install rows for the directory it was requested for.
    state.files = [];
    state.visibleFiles = [];
    state.selectedIndex = -1;
    state.auth = { upload: false, delete: false };
    state.error = null;
    state.page = 0;
    state.searchOffsets = offsets || [0];
    state.hasMore = false;
    state.nextOffset = 0;
    state.loading = !state.standaloneMode;
    dom.pager.hidden = true;
    dom.pager.innerHTML = '';
    dom.tableContainer.innerHTML = '';
    dom.stateContainer.innerHTML = '';
    dom.readmeSection.hidden = true;
    dom.readmeSection.innerHTML = '';
    ++readmeSeq;
    syncToolbarControls();
    if (state.standaloneMode) return loadStandalonePreview();

    dom.standaloneSection.hidden = true;
    dom.standaloneSection.innerHTML = '';
    dom.browserSection.hidden = false;
    var seq = ++requestSeq;
    var directory = state.dirPathname;
    var offset = state.searchOffsets[state.searchOffsets.length - 1];
    renderPathBar();
    renderLoadingSkeleton();
    renderSummaryCount('Loading…');

    return GHS.api.listDirectory(directory, state.searchQuery, state.showHidden, offset, state.sortField, state.sortAsc)
      .then(function (result) {
        if (seq !== requestSeq) return;
        if (offset && !result.files.length) {
          // The last match may have been deleted from the current page.
          return loadDirectory(state.searchOffsets.slice(0, -1), focusFirst);
        }
        state.files = result.files.map(function (file) {
          // Pin the target to the returned row, including nested search results.
          file.url = file.path ? GHS.api.buildRootItemUrl(file.path) : GHS.api.buildItemUrl(directory, file.name);
          return file;
        });
        state.loading = false;
        state.auth = result.auth;
        state.hasMore = result.hasMore && result.nextOffset > offset;
        state.nextOffset = result.nextOffset;
        syncToolbarControls();
        renderBrowserView();
        if (focusFirst && state.visibleFiles.length) setSelectedIndex(0, true);
        updateInlineReadme();
      })
      .catch(function (err) {
        if (seq !== requestSeq) return;
        state.loading = false;
        state.auth = { upload: false, delete: false };
        state.error = (err && err.message) ? err.message : 'Check your network connection and try again.';
        syncToolbarControls();
        renderBrowserView();
      });
  }

  function buildHistoryUrl(dirPath, search) {
    var cleanDir = GHS.api ? GHS.api.buildItemUrl(dirPath || '/', '') : (dirPath || '/');
    var cleanSearch = search == null ? '' : String(search).trim();
    if (cleanSearch) {
      return cleanDir + '?search=' + encodeURIComponent(cleanSearch);
    }
    return cleanDir;
  }

  function navigateTo(pathname, searchQuery, replaceHistory) {
    if (isSheetOpen()) GHS.sheets.closeAll();
    if (searchDebounceTimer) {
      clearTimeout(searchDebounceTimer);
      searchDebounceTimer = null;
    }

    var nextDir = GHS.api ? GHS.api.buildItemUrl(pathname || '/', '') : (pathname || '/');
    var nextSearch = searchQuery == null ? '' : String(searchQuery).trim();
    var targetUrl = buildHistoryUrl(nextDir, nextSearch);

    state.standaloneMode = false;
    state.filePathname = '';
    state.dirPathname = nextDir;
    state.searchQuery = nextSearch;
    state.selectedIndex = -1;

    if (dom.searchInput && dom.searchInput.value !== nextSearch) {
      dom.searchInput.value = nextSearch;
    }
    syncSearchClearButton();

    if (root.history && typeof root.history.pushState === 'function') {
      var method = replaceHistory ? 'replaceState' : 'pushState';
      try {
        root.history[method]({ dirPathname: nextDir, searchQuery: nextSearch }, '', targetUrl);
      } catch (e) {}
    }

    return loadDirectory();
  }

  function reload() {
    return loadDirectory(state.searchOffsets);
  }

  function copyLink(url, triggerEl) {
    var raw = String(url || '');
    var origin = (root.location && root.location.origin) ? root.location.origin : '';
    var fullUrl = /^https?:\/\//i.test(raw) ? raw : origin + raw;

    function onCopied() {
      showToast('Link copied to clipboard', 'success');
      if (triggerEl && GHS.icons && triggerEl.getAttribute('data-copy-active') !== '1') {
        var prevHtml = triggerEl.innerHTML;
        triggerEl.setAttribute('data-copy-active', '1');
        var onlyIcon = !triggerEl.querySelector('span');
        if (onlyIcon) {
          triggerEl.innerHTML = GHS.icons.get('check');
        }
        setTimeout(function () {
          triggerEl.innerHTML = prevHtml;
          triggerEl.removeAttribute('data-copy-active');
        }, 1400);
      }
    }

    function fallbackCopy() {
      if (typeof document === 'undefined' || !document.body) {
        return false;
      }
      var ta = document.createElement('textarea');
      ta.value = fullUrl;
      ta.setAttribute('readonly', 'readonly');
      ta.style.position = 'fixed';
      ta.style.top = '-9999px';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      var ok = false;
      try {
        ok = document.execCommand('copy');
      } catch (e) {
        ok = false;
      }
      document.body.removeChild(ta);
      return ok;
    }

    if (
      typeof navigator !== 'undefined' &&
      navigator.clipboard &&
      typeof navigator.clipboard.writeText === 'function'
    ) {
      return navigator.clipboard.writeText(fullUrl)
        .then(onCopied)
        .catch(function () {
          if (fallbackCopy()) {
            onCopied();
          } else {
            showToast('Unable to copy link automatically.', 'error');
          }
        });
    }

    if (fallbackCopy()) {
      onCopied();
    } else {
      showToast('Unable to copy link automatically.', 'error');
    }
    return Promise.resolve();
  }

  function buildRowContext(fileObj) {
    return {
      dirPathname: state.dirPathname,
      itemUrl: fileObj.url,
      auth: {
        upload: Boolean(state.auth && state.auth.upload),
        delete: Boolean(state.auth && state.auth.delete)
      },
      onDeleted: function () {
        reload();
      }
    };
  }

  function setSelectedIndex(nextIdx, scrollIntoView) {
    if (!dom.tableContainer) {
      state.selectedIndex = nextIdx;
      return;
    }
    if (nextIdx >= 0 && nextIdx < state.visibleFiles.length && Math.floor(nextIdx / pageSize) !== state.page) {
      state.selectedIndex = -1;
      state.page = Math.floor(nextIdx / pageSize);
      renderBrowserView();
    }
    if (!scrollIntoView && state.selectedIndex === nextIdx) return;
    var prevRow = dom.tableContainer.querySelector('.ghs-row.is-selected');
    if (prevRow) {
      prevRow.classList.remove('is-selected');
      prevRow.setAttribute('aria-selected', 'false');
    }
    state.selectedIndex = nextIdx;
    if (nextIdx >= 0 && nextIdx < state.visibleFiles.length) {
      var nextRow = dom.tableContainer.querySelector('.ghs-row[data-index="' + nextIdx + '"]');
      if (nextRow) {
        nextRow.classList.add('is-selected');
        nextRow.setAttribute('aria-selected', 'true');
        if (scrollIntoView && typeof nextRow.scrollIntoView === 'function') {
          nextRow.querySelector('.ghs-file-link').focus({ preventScroll: true });
          nextRow.scrollIntoView({ block: 'nearest' });
        }
      }
    }
  }

  function handleParentJump(fileObj) {
    if (!fileObj || !GHS.api) {
      return;
    }
    var api = GHS.api;
    var parentUrl = '';
    if (fileObj.path) {
      var pathParts = String(fileObj.path).split('/').filter(Boolean);
      var parentRel = pathParts.slice(0, -1).join('/');
      parentUrl = api.buildRootItemUrl(parentRel);
    } else {
      var nameParts = String(fileObj.name || '').split('/').filter(Boolean);
      var parentSub = nameParts.slice(0, -1).join('/');
      parentUrl = api.buildItemUrl(state.dirPathname, parentSub);
    }
    if (parentUrl.slice(-1) !== '/') {
      parentUrl += '/';
    }
    navigateTo(parentUrl, '');
  }

  function handleDeleteRow(fileObj, triggerBtn, immediateAlt) {
    if (state.loading || state.error || !state.visibleFiles.includes(fileObj) || !state.auth.delete) {
      return;
    }
    var itemUrl = fileObj.url;
    if (immediateAlt) {
      if (triggerBtn) {
        triggerBtn.disabled = true;
      }
      GHS.api.deleteItem(itemUrl)
        .then(function () {
          showToast('Deleted “' + fileObj.name + '”', 'success');
          reload();
        })
        .catch(function (err) {
          if (triggerBtn) {
            triggerBtn.disabled = false;
          }
          showToast(err && err.message ? err.message : 'Unable to delete item.', 'error');
        });
      return;
    }

    if (GHS.sheets && typeof GHS.sheets.openDeleteConfirm === 'function') {
      GHS.sheets.openDeleteConfirm(fileObj, itemUrl, function () {
        reload();
      });
    }
  }

  function handleOpenRowItem(fileObj) {
    if (!fileObj || !GHS.api) {
      return;
    }
    var itemUrl = fileObj.url;
    if (fileObj.type === 'dir') {
      var dirHref = itemUrl.slice(-1) === '/' ? itemUrl : itemUrl + '/';
      navigateTo(dirHref, '');
    } else if (root.location) {
      root.location.href = itemUrl;
    }
  }

  /* ------------------------------------------------------------------------
   * Auth User & Server Version Hydration
   * ------------------------------------------------------------------------ */
  function hydrateSysInfoAndUser() {
    if (!GHS.api) {
      return;
    }
    GHS.api.getSysInfo()
      .then(function (info) {
        if (info && info.version && info.version !== 'unknown') {
          state.version = info.version;
          if (dom.versionLabel) {
            var v = info.version.charAt(0) === 'v' ? info.version : 'v' + info.version;
            dom.versionLabel.textContent = 'GoHTTPServer ' + v;
          }
        }
      })
      .catch(function () {});

    var authType = (GHS.config && GHS.config.authType) ? String(GHS.config.authType) : '';
    if (authType !== 'openid' && authType !== 'oauth2-proxy') {
      return;
    }

    GHS.api.getCurrentUser().then(function (user) {
      state.user = user;
      if (!dom.authSlot || !GHS.icons) {
        return;
      }
      if (user) {
        var displayName = user.nickName || user.name || user.email;
        var logoutHtml = authType === 'openid'
          ? '<a class="ghs-btn ghs-btn-ghost ghs-btn-sm" href="' + escapeHtml(GHS.api.systemUrl('logout')) + '" title="Sign Out" aria-label="Sign out">' +
            GHS.icons.get('logout') + '<span>Sign Out</span></a>'
          : '';
        dom.authSlot.innerHTML =
          '<span class="ghs-user-pill" title="' + escapeHtml(user.email || displayName) + '">' +
          GHS.icons.get('user') +
          '<span>' + escapeHtml(displayName) + '</span>' +
          '</span>' +
          logoutHtml;
      } else if (authType === 'openid') {
        dom.authSlot.innerHTML =
          '<a class="ghs-btn ghs-btn-secondary ghs-btn-sm" href="' + escapeHtml(GHS.api.systemUrl('login')) + '">' +
          GHS.icons.get('user') + '<span>Sign In</span>' +
          '</a>';
      }
    });
  }

  /* ------------------------------------------------------------------------
   * Event Listeners & Full Keyboard Navigation
   * ------------------------------------------------------------------------ */
  function isNormalLeftClick(evt) {
    return (
      evt.button === 0 &&
      !evt.metaKey &&
      !evt.ctrlKey &&
      !evt.shiftKey &&
      !evt.altKey
    );
  }

  function isEditableTarget(el) {
    if (!el || !el.tagName) {
      return false;
    }
    var tag = el.tagName.toUpperCase();
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') {
      return true;
    }
    return Boolean(el.isContentEditable);
  }

  function isSheetOpen() {
    return Boolean(GHS.sheets && typeof GHS.sheets.isOpen === 'function' && GHS.sheets.isOpen());
  }

  function bindEvents() {
    if (typeof document === 'undefined') {
      return;
    }

    if (root.ResizeObserver) {
      new ResizeObserver(function () {
        document.documentElement.style.setProperty('--toolbar-height', dom.toolbar.offsetHeight + 'px');
      }).observe(dom.toolbar);
    }
    function setOptions(open, restoreFocus) {
      dom.btnMore.setAttribute('aria-expanded', String(open));
      if (restoreFocus) dom.btnMore.focus({ preventScroll: true });
    }
    dom.btnMore.addEventListener('click', function () {
      setOptions(dom.btnMore.getAttribute('aria-expanded') !== 'true');
    });
    document.addEventListener('click', function (event) {
      if (!dom.options.contains(event.target) && !dom.btnMore.contains(event.target)) {
        setOptions(false);
      }
    });
    var compact = root.matchMedia('(max-width: 767px)');
    if (compact.addEventListener) compact.addEventListener('change', function () { setOptions(false); });
    dom.toolbar.addEventListener('focusout', function (event) {
      if (!dom.toolbar.contains(event.relatedTarget)) setOptions(false);
    });
    dom.options.addEventListener('click', function (event) {
      if (event.target.closest('button, a') && dom.btnMore.getAttribute('aria-expanded') === 'true') {
        setOptions(false, true);
      }
    }, true);
    dom.sortSelect.addEventListener('change', function () {
      var parts = dom.sortSelect.value.split('-');
      sortBy(parts[0], parts[1] === 'asc');
      setOptions(false, true);
    });
    dom.pager.addEventListener('click', function (event) {
      var button = event.target.closest('[data-page]');
      if (!button || button.disabled) return;
      var current = state.searchQuery ? state.searchOffsets.length - 1 : state.page;
      changePage(current + (button.dataset.page === 'next' ? 1 : -1));
    });
    dom.pager.addEventListener('change', function (event) {
      var input = event.target;
      if (input.value && input.checkValidity()) changePage(input.valueAsNumber - 1);
      else input.value = state.page + 1;
    });
    dom.pager.addEventListener('keydown', function (event) {
      if (event.target.tagName === 'INPUT' && event.key === 'Enter') event.target.blur();
    });

    if (root.addEventListener && dom.toolbar) {
      root.addEventListener('scroll', function () {
        dom.toolbar.classList.toggle('is-scrolled', (root.scrollY || root.pageYOffset || 0) > 4);
      }, { passive: true });
    }

    if (dom.brandLink) {
      dom.brandLink.addEventListener('click', function (evt) {
        if (!isNormalLeftClick(evt)) {
          return;
        }
        evt.preventDefault();
        var rootUrl = GHS.api ? GHS.api.buildItemUrl('/', '') : '/';
        navigateTo(rootUrl, '');
      });
    }

    if (dom.btnUpload) {
      dom.btnUpload.addEventListener('click', function () {
        if (state.auth.upload && GHS.sheets && typeof GHS.sheets.openUpload === 'function') {
          GHS.sheets.openUpload(state.dirPathname, function () {
            reload();
          });
        }
      });
    }

    if (dom.btnMkdir) {
      dom.btnMkdir.addEventListener('click', function () {
        if (state.auth.upload && GHS.sheets && typeof GHS.sheets.openNewFolder === 'function') {
          GHS.sheets.openNewFolder(state.dirPathname, function () {
            reload();
          });
        }
      });
    }

    if (dom.btnHidden) {
      dom.btnHidden.addEventListener('click', function () {
        state.showHidden = !state.showHidden;
        setSessionFlag('ghs.showHidden', state.showHidden ? '1' : '0');
        syncHiddenButtonAppearance();
        if (state.searchQuery) loadDirectory();
        else renderBrowserView();
      });
    }

    if (dom.btnPhoneQr) {
      dom.btnPhoneQr.addEventListener('click', function () {
        if (GHS.sheets && typeof GHS.sheets.openQRCode === 'function') {
          GHS.sheets.openQRCode({
            title: getCurrentContextTitle(),
            subtitle: 'Scan with your phone camera to open this view',
            url: root.location ? root.location.href : state.dirPathname,
            isInstallable: false,
            fileType: state.standaloneMode ? 'file' : 'dir'
          });
        }
      });
    }

    if (dom.searchForm) {
      dom.searchForm.addEventListener('submit', function (evt) {
        evt.preventDefault();
        if (!dom.searchInput) {
          return;
        }
        var q = dom.searchInput.value.trim();
        navigateTo(state.dirPathname, q);
      });
    }

    if (dom.searchInput) {
      dom.searchInput.addEventListener('input', function () {
        syncSearchClearButton();
        var nextQ = dom.searchInput.value.trim();
        if (searchDebounceTimer) {
          clearTimeout(searchDebounceTimer);
        }
        searchDebounceTimer = setTimeout(function () {
          searchDebounceTimer = null;
          if (!state.standaloneMode && nextQ === state.searchQuery) {
            return;
          }
          var replace = Boolean(state.searchQuery && nextQ);
          navigateTo(state.dirPathname, nextQ, replace);
        }, 220);
      });

      dom.searchInput.addEventListener('keydown', function (evt) {
        if (evt.key === 'Escape') {
          evt.preventDefault();
          evt.stopPropagation();
          var hadQuery = Boolean(dom.searchInput.value || state.searchQuery);
          dom.searchInput.value = '';
          syncSearchClearButton();
          if (hadQuery) {
            navigateTo(state.dirPathname, '');
          }
          dom.searchInput.blur();
        } else if (evt.key === 'ArrowDown' && !state.standaloneMode && state.visibleFiles.length > 0) {
          evt.preventDefault();
          dom.searchInput.blur();
          setSelectedIndex(0, true);
        }
      });
    }

    if (dom.searchClear) {
      dom.searchClear.addEventListener('click', function () {
        if (!dom.searchInput) {
          return;
        }
        dom.searchInput.value = '';
        syncSearchClearButton();
        navigateTo(state.dirPathname, '');
        dom.searchInput.focus();
      });
    }

    if (dom.pathbar) {
      dom.pathbar.addEventListener('click', function (evt) {
        var navLink = evt.target.closest ? evt.target.closest('[data-path-nav]') : null;
        if (!navLink || !isNormalLeftClick(evt)) {
          return;
        }
        evt.preventDefault();
        navigateTo(navLink.getAttribute('data-path-nav'), '');
      });
    }

    if (dom.summaryCount) {
      dom.summaryCount.addEventListener('click', function (evt) {
        var btn = evt.target.closest ? evt.target.closest('[data-summary-action]') : null;
        if (!btn) {
          return;
        }
        var act = btn.getAttribute('data-summary-action');
        if (act === 'clear-search') {
          navigateTo(state.dirPathname, '');
        } else if (act === 'toggle-time') {
          state.relativeTime = !state.relativeTime;
          setSessionFlag('ghs.relativeTime', state.relativeTime ? '1' : '0');
          renderBrowserView();
        }
      });
    }

    if (dom.stateContainer) {
      dom.stateContainer.addEventListener('click', function (evt) {
        var btn = evt.target.closest ? evt.target.closest('[data-state-action]') : null;
        if (!btn) {
          return;
        }
        var action = btn.getAttribute('data-state-action');
        if (action === 'clear-search') {
          navigateTo(state.dirPathname, '');
        } else if (action === 'show-hidden') {
          state.showHidden = true;
          setSessionFlag('ghs.showHidden', '1');
          syncHiddenButtonAppearance();
          if (state.searchQuery) loadDirectory();
          else renderBrowserView();
        } else if (action === 'upload') {
          if (state.auth.upload && GHS.sheets && typeof GHS.sheets.openUpload === 'function') {
            GHS.sheets.openUpload(state.dirPathname, function () {
              reload();
            });
          }
        } else if (action === 'mkdir') {
          if (state.auth.upload && GHS.sheets && typeof GHS.sheets.openNewFolder === 'function') {
            GHS.sheets.openNewFolder(state.dirPathname, function () {
              reload();
            });
          }
        } else if (action === 'retry') {
          reload();
        } else if (action === 'go-home') {
          var homeUrl = GHS.api ? GHS.api.buildItemUrl('/', '') : '/';
          navigateTo(homeUrl, '');
        }
      });
    }

    if (dom.standaloneSection) {
      dom.standaloneSection.addEventListener('click', function (evt) {
        var btn = evt.target.closest ? evt.target.closest('[data-standalone-action]') : null;
        if (!btn) {
          return;
        }
        var act = btn.getAttribute('data-standalone-action');
        if (act === 'back' && isNormalLeftClick(evt)) {
          evt.preventDefault();
          navigateTo(state.dirPathname, '');
        } else if (act === 'copy') {
          copyLink(btn.getAttribute('data-url'), btn);
        }
      });
    }

    if (dom.tableContainer) {
      dom.tableContainer.addEventListener('click', function (evt) {
        var sortBtn = evt.target.closest ? evt.target.closest('[data-sort]') : null;
        if (sortBtn) {
          sortBy(sortBtn.dataset.sort);
          return;
        }

        var actionBtn = evt.target.closest ? evt.target.closest('[data-action]') : null;
        if (actionBtn) {
          var idx = Number(actionBtn.getAttribute('data-index'));
          var f = state.visibleFiles[idx];
          if (!f) {
            return;
          }
          setSelectedIndex(idx, false);
          var act = actionBtn.getAttribute('data-action');

          if (act === 'parent-jump') {
            handleParentJump(f);
          } else if (act === 'quicklook') {
            if (GHS.sheets && typeof GHS.sheets.openQuickLook === 'function') {
              GHS.sheets.openQuickLook(f, buildRowContext(f));
            }
          } else if (act === 'copy-link') {
            var itemUrl = f.url;
            var sharePath = f.type === 'dir' && itemUrl.slice(-1) !== '/' ? itemUrl + '/' : itemUrl;
            copyLink(sharePath, actionBtn);
          } else if (act === 'qrcode') {
            if (GHS.sheets && typeof GHS.sheets.openQRCode === 'function') {
              var inst = GHS.api.isMobileInstallable(f.name);
              GHS.sheets.openQRCode({
                title: f.name,
                subtitle: inst
                  ? 'Scan with your device camera to install'
                  : 'Scan with your device camera to open or download',
                url: GHS.api.buildInstallUrl(state.dirPathname, f.name),
                isInstallable: inst,
                fileType: getFileExtension(f.name)
              });
            }
          } else if (act === 'delete') {
            handleDeleteRow(f, actionBtn, Boolean(evt.altKey));
          } else if (act === 'mobile-more') {
            if (GHS.sheets && typeof GHS.sheets.openMobileActions === 'function') {
              GHS.sheets.openMobileActions(f, buildRowContext(f));
            }
          }
          return;
        }

        var openLink = evt.target.closest ? evt.target.closest('[data-row-open]') : null;
        if (openLink) {
          var openIdx = Number(openLink.getAttribute('data-row-open'));
          var openFile = state.visibleFiles[openIdx];
          if (!openFile) {
            return;
          }
          setSelectedIndex(openIdx, false);
          if (openFile.type === 'dir' && isNormalLeftClick(evt)) {
            evt.preventDefault();
            var dirUrl = openFile.url;
            navigateTo(dirUrl.slice(-1) === '/' ? dirUrl : dirUrl + '/', '');
          }
          return;
        }

        var anyAnchor = evt.target.closest ? evt.target.closest('a, button') : null;
        if (anyAnchor) {
          return;
        }

        var rowEl = evt.target.closest ? evt.target.closest('.ghs-row[data-index]') : null;
        if (rowEl) {
          setSelectedIndex(Number(rowEl.getAttribute('data-index')), false);
        }
      });

      dom.tableContainer.addEventListener('dblclick', function (evt) {
        if (evt.target.closest && evt.target.closest('a, button')) {
          return;
        }
        var rowEl = evt.target.closest ? evt.target.closest('.ghs-row[data-index]') : null;
        if (!rowEl) {
          return;
        }
        var idx = Number(rowEl.getAttribute('data-index'));
        var f = state.visibleFiles[idx];
        if (f) {
          handleOpenRowItem(f);
        }
      });

      dom.tableContainer.addEventListener('focusin', function (evt) {
        var rowLink = evt.target.closest ? evt.target.closest('.ghs-row[data-index]') : null;
        if (rowLink) {
          setSelectedIndex(Number(rowLink.dataset.index), false);
        }
      });
    }

    if (root.addEventListener) {
      root.addEventListener('popstate', function () {
        clearTimeout(searchDebounceTimer);
        if (GHS.sheets && typeof GHS.sheets.closeAll === 'function' && isSheetOpen()) {
          GHS.sheets.closeAll();
        }
        parseLocationIntoState();
        loadDirectory();
      });
    }

    document.addEventListener('keydown', function (evt) {
      if (evt.defaultPrevented || isSheetOpen()) {
        return;
      }

      if ((evt.metaKey || evt.ctrlKey) && !evt.altKey && !evt.shiftKey && evt.key.toLowerCase() === 'k') {
        if (dom.searchInput) {
          evt.preventDefault();
          dom.searchInput.focus();
          dom.searchInput.select();
        }
        return;
      }

      if (dom.btnMore.getAttribute('aria-expanded') === 'true') {
        if (evt.key === 'Escape') {
          evt.preventDefault();
          setOptions(false, true);
        }
        return;
      }

      if (isEditableTarget(evt.target)) {
        return;
      }

      if (evt.key === '/' && !evt.metaKey && !evt.ctrlKey && !evt.altKey) {
        if (dom.searchInput) {
          evt.preventDefault();
          dom.searchInput.focus();
          dom.searchInput.select();
        }
        return;
      }

      if (state.standaloneMode) {
        if (
          (evt.key === 'Backspace' && !evt.metaKey && !evt.ctrlKey) ||
          (evt.key === 'ArrowUp' && evt.altKey && !evt.metaKey && !evt.ctrlKey)
        ) {
          evt.preventDefault();
          navigateTo(state.dirPathname, '');
        }
        return;
      }

      if (
        (evt.key === 'Backspace' && !evt.metaKey && !evt.ctrlKey && !evt.altKey) ||
        (evt.key === 'ArrowUp' && evt.altKey && !evt.metaKey && !evt.ctrlKey)
      ) {
        if (GHS.api && GHS.api.stripPrefix(state.dirPathname) !== '/') {
          evt.preventDefault();
          navigateTo(getParentDirPathname(state.dirPathname), '');
        }
        return;
      }

      if (evt.metaKey || evt.ctrlKey || evt.altKey) {
        return;
      }

      if (state.loading || state.error) return;
      var count = state.visibleFiles.length;
      if (evt.key === 'ArrowDown' && count > 0) {
        evt.preventDefault();
        var nextDown = state.selectedIndex < 0 ? 0 : Math.min(count - 1, state.selectedIndex + 1);
        setSelectedIndex(nextDown, true);
        return;
      }

      if (evt.key === 'ArrowUp' && count > 0) {
        evt.preventDefault();
        var nextUp = state.selectedIndex < 0 ? count - 1 : Math.max(0, state.selectedIndex - 1);
        setSelectedIndex(nextUp, true);
        return;
      }

      if (evt.key === 'Enter' && state.selectedIndex >= 0 && state.visibleFiles[state.selectedIndex]) {
        var activeTag = evt.target && evt.target.tagName ? evt.target.tagName.toUpperCase() : '';
        if (activeTag === 'BUTTON' || activeTag === 'A') {
          return;
        }
        evt.preventDefault();
        handleOpenRowItem(state.visibleFiles[state.selectedIndex]);
        return;
      }

      if (evt.key === ' ' && state.selectedIndex >= 0 && state.visibleFiles[state.selectedIndex]) {
        var spaceTag = evt.target && evt.target.tagName ? evt.target.tagName.toUpperCase() : '';
        if (spaceTag === 'BUTTON') {
          return;
        }
        evt.preventDefault();
        if (GHS.sheets && typeof GHS.sheets.openQuickLook === 'function') {
          var selectedFile = state.visibleFiles[state.selectedIndex];
          GHS.sheets.openQuickLook(selectedFile, buildRowContext(selectedFile));
        }
        return;
      }

      if (evt.key === 'Escape' && state.selectedIndex >= 0) {
        setSelectedIndex(-1, false);
      }
    });
  }

  function init() {
    if (initialized) {
      return reload();
    }
    initialized = true;

    state.showHidden = getSessionFlag('ghs.showHidden', '0') === '1';
    var savedSort = getSessionFlag('ghs.sortField', 'name');
    if (savedSort === 'name' || savedSort === 'size' || savedSort === 'mtime') {
      state.sortField = savedSort;
    }
    state.sortAsc = getSessionFlag('ghs.sortAsc', '1') !== '0';
    state.relativeTime = getSessionFlag('ghs.relativeTime', '0') === '1';

    cacheDom();
    hydrateStaticButtonIcons();
    parseLocationIntoState();
    syncToolbarControls();
    bindEvents();
    hydrateSysInfoAndUser();

    return loadDirectory();
  }

  GHS.app = {
    init: init,
    reload: reload,
    navigateTo: navigateTo,
    copyLink: copyLink,
    _sanitizeHtml: GHS.preview.sanitize,
    _getState: function () {
      return state;
    }
  };

  if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
    document.addEventListener('DOMContentLoaded', function () {
      if (GHS.sheets && typeof GHS.sheets.init === 'function') {
        GHS.sheets.init();
      }
      GHS.app.init();
    });
  }
})(typeof window !== 'undefined' ? window : globalThis);
