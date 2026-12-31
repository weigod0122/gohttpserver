// Common preview policy for inline README, Quick Look and standalone pages.
(function (root) {
  'use strict';

  var GHS = root.GHS;
  var TEXT_LIMIT = 512 * 1024;
  var MARKDOWN_LIMIT = 1024 * 1024;

  var IMAGE_EXTS = {
    png: true, jpg: true, jpeg: true, gif: true, svg: true,
    webp: true, bmp: true, ico: true, avif: true
  };

  var MARKDOWN_EXTS = {
    md: true, markdown: true, mdx: true
  };

  var CODE_TEXT_EXTS = {
    txt: true, log: true, go: true, py: true, js: true, mjs: true, cjs: true,
    ts: true, tsx: true, jsx: true, json: true, yml: true, yaml: true,
    toml: true, xml: true, html: true, htm: true, css: true, scss: true,
    less: true, sh: true, bash: true, zsh: true, c: true, cpp: true, cc: true,
    h: true, hpp: true, java: true, kt: true, swift: true, rs: true, rb: true,
    php: true, sql: true, ini: true, conf: true, cfg: true, env: true,
    csv: true, tsv: true, mod: true, sum: true, vue: true, svelte: true,
    properties: true, gradle: true, lua: true, r: true, pl: true, proto: true,
    gitignore: true, dockerignore: true, editorconfig: true, makefile: true,
    dockerfile: true
  };

  var KNOWN_TEXT_BASENAMES = {
    makefile: true, dockerfile: true, license: true, licence: true,
    readme: true, authors: true, contributors: true, changelog: true,
    gemfile: true, rakefile: true, procfile: true, caddyfile: true
  };

  var AUDIO_EXTS = {
    mp3: true, wav: true, ogg: true, m4a: true, aac: true, flac: true, opus: true
  };

  var VIDEO_EXTS = {
    mp4: true, webm: true, mov: true, m4v: true, avi: true, mkv: true
  };

  var KNOWN_BINARY_EXTS = {
    ipa: true, apk: true, dmg: true, pkg: true, exe: true, msi: true,
    deb: true, rpm: true, appimage: true, zip: true, tar: true, gz: true,
    tgz: true, bz2: true, xz: true, '7z': true, rar: true, zst: true,
    iso: true, img: true, bin: true, dat: true, db: true, sqlite: true,
    sqlite3: true, o: true, a: true, so: true, dylib: true, dll: true,
    class: true, jar: true, war: true, pyc: true, wasm: true,
    woff: true, woff2: true, ttf: true, otf: true, eot: true,
    doc: true, docx: true, xls: true, xlsx: true, ppt: true, pptx: true,
    sketch: true, fig: true, psd: true, ai: true, heic: true, heif: true,
    tiff: true, tif: true
  };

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

  function escapeHtml(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function determinePreviewKind(fileObj, info) {
    if (fileObj && fileObj.type === 'dir') return 'dir';
    var name = (fileObj && fileObj.name) || (info && info.name) || '';
    var ext = getExtension(name);
    var lowerBase = getBasename(name).toLowerCase();

    if (IMAGE_EXTS[ext]) return 'image';
    if (MARKDOWN_EXTS[ext] || (info && info.type === 'markdown')) return 'markdown';
    if (AUDIO_EXTS[ext]) return 'audio';
    if (VIDEO_EXTS[ext]) return 'video';
    if (ext === 'pdf') return 'pdf';
    if (ext === 'apk' || (info && info.type === 'apk')) return 'apk';
    if (ext === 'ipa') return 'ipa';
    if (KNOWN_BINARY_EXTS[ext]) return 'binary';
    if (CODE_TEXT_EXTS[ext] || KNOWN_TEXT_BASENAMES[lowerBase]) return 'code';
    if (info && info.type === 'text') return 'code';
    return 'binary';
  }

  // Parse in an inert template. Keep only document markup and explicitly
  // supported attributes, so embedded HTML cannot add controls to the app.
  var tags = new Set(('a abbr b blockquote br caption code dd del details div dl dt em h1 h2 h3 h4 h5 h6 ' +
    'hr i img input ins kbd li mark ol p pre s samp small span strong sub summary sup table tbody td th ' +
    'thead tfoot tr ul wbr').split(' '));
  var attributes = new Set(('alt title width height colspan rowspan align checked disabled type start open').split(' '));

  function sanitizeHtml(html, baseDir) {
    if (typeof document === 'undefined') return escapeHtml(html);
    var template = document.createElement('template');
    template.innerHTML = html;
    var base = new URL(baseDir || './', root.location.href);
    template.content.querySelectorAll('*').forEach(function (el) {
      var tag = el.localName;
      if (!tags.has(tag) || el.namespaceURI !== 'http://www.w3.org/1999/xhtml' ||
          (tag === 'input' && el.type !== 'checkbox')) {
        el.remove();
        return;
      }
      if (tag === 'input') el.disabled = true;
      Array.from(el.attributes).forEach(function (attr) {
        var name = attr.name;
        if (attributes.has(name)) return;
        el.removeAttribute(name);
        if (!((tag === 'a' && name === 'href') || (tag === 'img' && name === 'src'))) return;
        var value = attr.value.trim();
        if (tag === 'img' && /^data:image\/(png|jpe?g|gif|webp);/i.test(value)) {
          el.setAttribute(name, value);
          return;
        }
        try {
          var target = new URL(value, base);
          if (!/^https?:$/.test(target.protocol) &&
              !(tag === 'a' && /^(mailto|tel):$/.test(target.protocol))) return;
          el.setAttribute(name, value.startsWith('#') ? value : target.href);
          if (tag === 'a') el.setAttribute('rel', 'noopener noreferrer');
        } catch (_err) { /* Ignore malformed links. */ }
      });
    });
    return template.innerHTML;
  }

  function renderMarkdownToSafeHtml(markdownText, baseDirPathname) {
    var rawText = String(markdownText == null ? '' : markdownText);
    if (root.showdown && typeof root.showdown.Converter === 'function') {
      var converter = new root.showdown.Converter({
        tables: true,
        omitExtraWLInCodeBlocks: true,
        parseImgDimensions: true,
        simplifiedAutoLink: true,
        literalMidWordUnderscores: true,
        tasklists: true,
        ghCodeBlocks: true,
        smoothLivePreview: true,
        strikethrough: true
      });
      var dirty = converter.makeHtml(rawText);
      return sanitizeHtml(dirty, baseDirPathname);
    }
    return '<pre><code>' + escapeHtml(rawText) + '</code></pre>';
  }

  function render(url, kind, inline) {
    var markdown = kind === 'markdown';
    var maxBytes = markdown && !inline ? MARKDOWN_LIMIT : TEXT_LIMIT;
    var library = markdown && !root.showdown
      ? GHS.api.loadScript('markdown').catch(function () { /* use escaped text */ })
      : Promise.resolve();
    return Promise.all([GHS.api.readPreview(url, maxBytes), library]).then(function (results) {
      var result = results[0];
      var download = '<a href="' + escapeHtml(url + '?download=true') + '" download>Download full file</a>';
      if (result.text.indexOf('\u0000') !== -1) {
        return '<p class="ghs-preview-notice">Binary content. ' + download + '</p>';
      }
      var notice = result.truncated
        ? '<p class="ghs-preview-notice" role="status">Preview truncated. ' + download + '</p>'
        : '';
      var directory = url.slice(0, url.lastIndexOf('/') + 1);
      // An incomplete Markdown document may end inside a tag or code fence.
      var content = markdown && !result.truncated
        ? '<div class="markdown-body">' + renderMarkdownToSafeHtml(result.text, directory) + '</div>'
        : '<pre class="ghs-code-preview"><code>' + escapeHtml(result.text) + '</code></pre>';
      return notice + content;
    });
  }

  GHS.preview = { kind: determinePreviewKind, render: render, sanitize: sanitizeHtml };
})(window);
