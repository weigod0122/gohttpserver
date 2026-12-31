/*!
 * GoHTTPServer — SF-Symbol-Inspired Inline SVG Icon System
 * Exposes window.GHS.icons.{ get, forFile }
 */
(function (root) {
  'use strict';

  var GHS = root.GHS = root.GHS || {};

  function svgWrap(inner) {
    return (
      '<svg viewBox="0 0 20 20" width="18" height="18" fill="none" ' +
      'stroke="currentColor" stroke-width="1.6" stroke-linecap="round" ' +
      'stroke-linejoin="round" aria-hidden="true" focusable="false">' +
      inner +
      '</svg>'
    );
  }

  var DOC_OUTLINE =
    '<path d="M5.25 2.5h6.15L15.5 6.6v9.65a1.25 1.25 0 0 1-1.25 1.25h-9A1.25 1.25 0 0 1 4 16.25V3.75A1.25 1.25 0 0 1 5.25 2.5Z"/>' +
    '<path d="M11.25 2.6v3.65c0 .36.29.65.65.65h3.5"/>';

  var ICONS = {
    'folder': svgWrap(
      '<path fill="currentColor" fill-opacity="0.14" d="M2.5 5.5A1.75 1.75 0 0 1 4.25 3.75h3.3c.47 0 .92.19 1.25.52l.95.98h5.99A1.75 1.75 0 0 1 17.5 7v7.75a1.75 1.75 0 0 1-1.75 1.75H4.25A1.75 1.75 0 0 1 2.5 14.75V5.5Z"/>'
    ),
    'folder-git': svgWrap(
      '<path fill="currentColor" fill-opacity="0.12" d="M2.5 5.5A1.75 1.75 0 0 1 4.25 3.75h3.3c.47 0 .92.19 1.25.52l.95.98h5.99A1.75 1.75 0 0 1 17.5 7v7.75a1.75 1.75 0 0 1-1.75 1.75H4.25A1.75 1.75 0 0 1 2.5 14.75V5.5Z"/>' +
      '<circle cx="8" cy="9.25" r="1.15"/>' +
      '<circle cx="8" cy="13.5" r="1.15"/>' +
      '<circle cx="12.25" cy="10.75" r="1.15"/>' +
      '<path d="M8 10.4v1.95M11.1 10.75H9.6a1.6 1.6 0 0 0-1.6 1.6"/>'
    ),
    'folder-plus': svgWrap(
      '<path d="M2.5 5.5A1.75 1.75 0 0 1 4.25 3.75h3.3c.47 0 .92.19 1.25.52l.95.98h5.99A1.75 1.75 0 0 1 17.5 7v7.75a1.75 1.75 0 0 1-1.75 1.75H4.25A1.75 1.75 0 0 1 2.5 14.75V5.5Z"/>' +
      '<path d="M10 8.75v4.5M7.75 11h4.5"/>'
    ),
    'folder-up': svgWrap(
      '<path d="M2.5 5.5A1.75 1.75 0 0 1 4.25 3.75h3.3c.47 0 .92.19 1.25.52l.95.98h5.99A1.75 1.75 0 0 1 17.5 7v7.75a1.75 1.75 0 0 1-1.75 1.75H4.25A1.75 1.75 0 0 1 2.5 14.75V5.5Z"/>' +
      '<path d="M10 13.5V8.75M7.85 10.8 10 8.65l2.15 2.15"/>'
    ),
    'file-text': svgWrap(
      DOC_OUTLINE +
      '<path d="M6.75 10.25h6M6.75 12.75h6M6.75 15h3.75"/>'
    ),
    'file-code': svgWrap(
      DOC_OUTLINE +
      '<path d="M8.3 10.5 6.5 12.25 8.3 14M11.2 10.5 13 12.25 11.2 14"/>'
    ),
    'file-markdown': svgWrap(
      '<rect x="2.5" y="4.25" width="15" height="11.5" rx="2"/>' +
      '<path d="M5.25 12.75V7.5l2.15 2.65 2.15-2.65v5.25M13.35 7.5v5.1M11.75 10.95l1.6 1.75 1.6-1.75"/>'
    ),
    'file-image': svgWrap(
      '<rect x="2.75" y="3.5" width="14.5" height="13" rx="2"/>' +
      '<circle cx="7" cy="7.5" r="1.35"/>' +
      '<path d="m3.25 14.5 3.9-3.65a1 1 0 0 1 1.38.02l2.22 2.18 2.15-1.95a1 1 0 0 1 1.36.02l2.64 2.53"/>'
    ),
    'file-audio': svgWrap(
      '<path d="M8.25 14.25V5.6l7-1.6v8.75"/>' +
      '<circle cx="6.25" cy="14.25" r="2"/>' +
      '<circle cx="13.25" cy="12.75" r="2"/>' +
      '<path d="m8.25 8.2 7-1.6"/>'
    ),
    'file-video': svgWrap(
      '<rect x="2.5" y="3.75" width="15" height="12.5" rx="2"/>' +
      '<path fill="currentColor" fill-opacity="0.16" d="m8.35 7.35 4.65 2.65-4.65 2.65V7.35Z"/>'
    ),
    'file-pdf': svgWrap(
      DOC_OUTLINE +
      '<path d="M6.75 14.25c1.5-1.2 2.75-3.4 3.1-5.1.35 1.85 1.4 3.6 3.15 4.35-1.7-.2-4.35-.05-6.25.75Z"/>'
    ),
    'file-archive': svgWrap(
      DOC_OUTLINE +
      '<path d="M8.25 6.5h1.2M8.25 8.5h1.2M8.25 10.5h1.2"/>' +
      '<rect x="7.6" y="12.2" width="2.5" height="2.6" rx="0.6"/>'
    ),
    'file-apple': svgWrap(
      '<rect x="3" y="3" width="14" height="14" rx="3.4" fill="currentColor" fill-opacity="0.12"/>' +
      '<path d="M10 6.2 6.6 13.2M10 6.2l3.4 7M7.15 11.45h5.7"/>'
    ),
    'file-android': svgWrap(
      '<path d="M5.25 11.5a4.75 4.75 0 0 1 9.5 0v3.25a1.25 1.25 0 0 1-1.25 1.25h-7a1.25 1.25 0 0 1-1.25-1.25V11.5Z" fill="currentColor" fill-opacity="0.12"/>' +
      '<path d="m6.6 5.1 1.25 1.85M13.4 5.1l-1.25 1.85M5.35 11.5h9.3"/>' +
      '<circle cx="8.15" cy="9.45" r="0.55" fill="currentColor" stroke="none"/>' +
      '<circle cx="11.85" cy="9.45" r="0.55" fill="currentColor" stroke="none"/>'
    ),
    'file-windows': svgWrap(
      '<rect x="3.25" y="3.25" width="13.5" height="13.5" rx="2"/>' +
      '<path d="M10 3.5v13M3.5 10h13"/>'
    ),
    'search': svgWrap(
      '<circle cx="8.75" cy="8.75" r="5.25"/>' +
      '<path d="m12.6 12.6 4.15 4.15"/>'
    ),
    'x-circle': svgWrap(
      '<circle cx="10" cy="10" r="7.25" fill="currentColor" fill-opacity="0.14"/>' +
      '<path d="m7.65 7.65 4.7 4.7M12.35 7.65l-4.7 4.7"/>'
    ),
    'close': svgWrap(
      '<path d="m5.25 5.25 9.5 9.5M14.75 5.25l-9.5 9.5"/>'
    ),
    'upload': svgWrap(
      '<path d="M10 13.25V3.5M6.35 7.1 10 3.45l3.65 3.65"/>' +
      '<path d="M3.5 13.25v1.75a1.75 1.75 0 0 0 1.75 1.75h9.5a1.75 1.75 0 0 0 1.75-1.75v-1.75"/>'
    ),
    'download': svgWrap(
      '<path d="M10 3.25v9.75M6.35 9.4 10 13.05l3.65-3.65"/>' +
      '<path d="M3.5 13.25v1.75a1.75 1.75 0 0 0 1.75 1.75h9.5a1.75 1.75 0 0 0 1.75-1.75v-1.75"/>'
    ),
    'archive': svgWrap(
      '<rect x="2.5" y="3.75" width="15" height="3.25" rx="1"/>' +
      '<path d="M3.75 7v8a1.5 1.5 0 0 0 1.5 1.5h9.5a1.5 1.5 0 0 0 1.5-1.5V7"/>' +
      '<path d="M8.25 10.5h3.5"/>'
    ),
    'eye': svgWrap(
      '<path d="M2.1 10c1.6-3.45 4.6-5.25 7.9-5.25S16.3 6.55 17.9 10c-1.6 3.45-4.6 5.25-7.9 5.25S3.7 13.45 2.1 10Z"/>' +
      '<circle cx="10" cy="10" r="2.35"/>'
    ),
    'eye-off': svgWrap(
      '<path d="M3 3l14 14"/>' +
      '<path d="M8.35 4.95A8.3 8.3 0 0 1 10 4.75c3.3 0 6.3 1.8 7.9 5.25a9.3 9.3 0 0 1-2.55 3.35M5.35 6.8A9.3 9.3 0 0 0 2.1 10c1.6 3.45 4.6 5.25 7.9 5.25 1.15 0 2.25-.22 3.28-.64"/>' +
      '<path d="M8.35 8.35a2.35 2.35 0 0 0 3.3 3.3"/>'
    ),
    'quicklook': svgWrap(
      '<path d="M2.25 10c1.55-3.35 4.5-5.1 7.75-5.1s6.2 1.75 7.75 5.1c-1.55 3.35-4.5 5.1-7.75 5.1S3.8 13.35 2.25 10Z"/>' +
      '<circle cx="10" cy="10" r="2.25"/>'
    ),
    'info': svgWrap(
      '<circle cx="10" cy="10" r="7.25"/>' +
      '<path d="M10 9.1v4.4"/>' +
      '<circle cx="10" cy="6.45" r="0.75" fill="currentColor" stroke="none"/>'
    ),
    'copy': svgWrap(
      '<rect x="7" y="6.75" width="9.5" height="10" rx="1.75"/>' +
      '<path d="M4.75 13.25H4.5A1.75 1.75 0 0 1 2.75 11.5v-7A1.75 1.75 0 0 1 4.5 2.75h6.75A1.75 1.75 0 0 1 13 4.5v.25"/>'
    ),
    'check': svgWrap(
      '<path d="m4.25 10.5 3.75 3.75 7.75-8.25"/>'
    ),
    'qrcode': svgWrap(
      '<rect x="3" y="3" width="5.25" height="5.25" rx="1"/>' +
      '<rect x="11.75" y="3" width="5.25" height="5.25" rx="1"/>' +
      '<rect x="3" y="11.75" width="5.25" height="5.25" rx="1"/>' +
      '<path d="M11.75 11.75h2v2h-2zM15 11.75h2v2h-2zM11.75 15h2v2h-2zM15 15h2v2h-2z"/>'
    ),
    'phone': svgWrap(
      '<rect x="5.25" y="2.25" width="9.5" height="15.5" rx="2.25"/>' +
      '<path d="M8.75 4.75h2.5M9 15.25h2"/>'
    ),
    'trash': svgWrap(
      '<path d="M3.75 5.5h12.5M7.5 5.5V4a1.25 1.25 0 0 1 1.25-1.25h2.5A1.25 1.25 0 0 1 12.5 4v1.5"/>' +
      '<path d="m5.25 5.5.7 10.25A1.5 1.5 0 0 0 7.45 17.2h5.1a1.5 1.5 0 0 0 1.5-1.45l.7-10.25"/>' +
      '<path d="M8.5 8.75v5.25M11.5 8.75v5.25"/>'
    ),
    'chevron-right': svgWrap(
      '<path d="m7.5 4.75 5.25 5.25-5.25 5.25"/>'
    ),
    'chevron-left': svgWrap(
      '<path d="M12.5 4.75 7.25 10l5.25 5.25"/>'
    ),
    'arrow-up': svgWrap(
      '<path d="M10 15.75V4.25M5.25 9 10 4.25 14.75 9"/>'
    ),
    'arrow-down': svgWrap(
      '<path d="M10 4.25v11.5M5.25 11 10 15.75 14.75 11"/>'
    ),
    'home': svgWrap(
      '<path d="M3 8.75 10 3l7 5.75"/>' +
      '<path d="M4.75 7.6v8.15A1.25 1.25 0 0 0 6 17h8a1.25 1.25 0 0 0 1.25-1.25V7.6"/>'
    ),
    'more': svgWrap(
      '<circle cx="5" cy="10" r="1.35" fill="currentColor" stroke="none"/>' +
      '<circle cx="10" cy="10" r="1.35" fill="currentColor" stroke="none"/>' +
      '<circle cx="15" cy="10" r="1.35" fill="currentColor" stroke="none"/>'
    ),
    'user': svgWrap(
      '<circle cx="10" cy="7" r="3.1"/>' +
      '<path d="M4.25 16.5c.85-2.7 3.1-4.15 5.75-4.15s4.9 1.45 5.75 4.15"/>'
    ),
    'logout': svgWrap(
      '<path d="M11.5 16.75H5.25a1.5 1.5 0 0 1-1.5-1.5V4.75a1.5 1.5 0 0 1 1.5-1.5h6.25"/>' +
      '<path d="M8.5 10h8M13.5 6.85 16.65 10l-3.15 3.15"/>'
    ),
    'external': svgWrap(
      '<path d="M11.5 3.5h5v5M16.25 3.75 9.25 10.75"/>' +
      '<path d="M15 11.5v3.25a1.75 1.75 0 0 1-1.75 1.75h-8A1.75 1.75 0 0 1 3.5 14.75v-8A1.75 1.75 0 0 1 5.25 5H8.5"/>'
    ),
    'install': svgWrap(
      '<rect x="3.25" y="3.25" width="13.5" height="13.5" rx="3.25"/>' +
      '<path d="M10 6.5v6M7.4 10.1 10 12.7l2.6-2.6"/>'
    ),
    'alert': svgWrap(
      '<path d="M8.68 3.85a1.52 1.52 0 0 1 2.64 0l5.95 10.45a1.5 1.5 0 0 1-1.3 2.25H4.03a1.5 1.5 0 0 1-1.3-2.25L8.68 3.85Z"/>' +
      '<path d="M10 7.75v3.75"/>' +
      '<circle cx="10" cy="14" r="0.75" fill="currentColor" stroke="none"/>'
    ),
    'sparkles': svgWrap(
      '<path d="m9.25 3.25 1.35 3.9 3.9 1.35-3.9 1.35-1.35 3.9-1.35-3.9-3.9-1.35 3.9-1.35 1.35-3.9Z"/>' +
      '<path d="m15.25 12.25.65 1.85 1.85.65-1.85.65-.65 1.85-.65-1.85-1.85-.65 1.85-.65.65-1.85Z"/>'
    )
  };

  var CODE_KINDS = {
    go: 'Go Source',
    py: 'Python Script',
    js: 'JavaScript Source',
    mjs: 'JavaScript Module',
    cjs: 'JavaScript Source',
    ts: 'TypeScript Source',
    tsx: 'TypeScript JSX',
    jsx: 'JavaScript JSX',
    rs: 'Rust Source',
    java: 'Java Source',
    c: 'C Source',
    cpp: 'C++ Source',
    cc: 'C++ Source',
    h: 'C/C++ Header',
    hpp: 'C++ Header',
    rb: 'Ruby Script',
    php: 'PHP Script',
    sh: 'Shell Script',
    bash: 'Bash Script',
    zsh: 'Zsh Script',
    yml: 'YAML Configuration',
    yaml: 'YAML Configuration',
    json: 'JSON Document',
    toml: 'TOML Configuration',
    html: 'HTML Document',
    htm: 'HTML Document',
    css: 'CSS Stylesheet',
    scss: 'SCSS Stylesheet',
    sql: 'SQL Query',
    swift: 'Swift Source',
    kt: 'Kotlin Source',
    xml: 'XML Document',
    plist: 'Property List',
    vue: 'Vue Component'
  };

  var IMAGE_KINDS = {
    png: 'PNG Image',
    jpg: 'JPEG Image',
    jpeg: 'JPEG Image',
    gif: 'GIF Image',
    svg: 'SVG Vector Image',
    webp: 'WebP Image',
    ico: 'Icon Image',
    bmp: 'Bitmap Image',
    tiff: 'TIFF Image',
    tif: 'TIFF Image',
    avif: 'AVIF Image',
    heic: 'HEIC Image'
  };

  var AUDIO_KINDS = {
    mp3: 'MP3 Audio',
    wav: 'WAV Audio',
    flac: 'FLAC Lossless Audio',
    aac: 'AAC Audio',
    ogg: 'Ogg Audio',
    m4a: 'MPEG-4 Audio'
  };

  var VIDEO_KINDS = {
    mp4: 'MP4 Video',
    mov: 'QuickTime Movie',
    webm: 'WebM Video',
    mkv: 'Matroska Video',
    avi: 'AVI Video',
    m4v: 'MPEG-4 Video'
  };

  var ARCHIVE_KINDS = {
    zip: 'ZIP Archive',
    tar: 'TAR Archive',
    gz: 'Gzip Archive',
    tgz: 'Compressed TAR Archive',
    bz2: 'Bzip2 Archive',
    xz: 'XZ Archive',
    '7z': '7-Zip Archive',
    rar: 'RAR Archive'
  };

  function get(name) {
    return ICONS[name] || ICONS['file-text'];
  }

  function extractBaseAndExt(rawName) {
    var clean = String(rawName || '').replace(/\/+$/, '');
    var parts = clean.split('/');
    var base = parts[parts.length - 1] || '';
    var dotIdx = base.lastIndexOf('.');
    var ext = dotIdx > 0 && dotIdx < base.length - 1 ? base.slice(dotIdx + 1).toLowerCase() : '';
    return { base: base, ext: ext };
  }

  function forFile(fileObj) {
    var f = fileObj || {};
    var rawName = f.name || f.path || '';
    var parsed = extractBaseAndExt(rawName);
    var baseLower = parsed.base.toLowerCase();
    var ext = parsed.ext;

    if (f.type === 'dir') {
      if (parsed.base === '.git' || rawName === '.git') {
        return {
          iconSvg: get('folder-git'),
          categoryClass: 'icon-folder',
          kindLabel: 'Git Repository Folder'
        };
      }
      return {
        iconSvg: get('folder'),
        categoryClass: 'icon-folder',
        kindLabel: 'Folder'
      };
    }

    if (ext === 'md' || ext === 'markdown') {
      return {
        iconSvg: get('file-markdown'),
        categoryClass: 'icon-markdown',
        kindLabel: 'Markdown Document'
      };
    }

    if (
      Object.prototype.hasOwnProperty.call(CODE_KINDS, ext) ||
      baseLower === 'dockerfile' ||
      baseLower === 'makefile' ||
      baseLower === '.gitignore' ||
      baseLower === '.ghs.yml'
    ) {
      return {
        iconSvg: get('file-code'),
        categoryClass: 'icon-code',
        kindLabel: CODE_KINDS[ext] || 'Source Code'
      };
    }

    if (Object.prototype.hasOwnProperty.call(IMAGE_KINDS, ext)) {
      return {
        iconSvg: get('file-image'),
        categoryClass: 'icon-image',
        kindLabel: IMAGE_KINDS[ext]
      };
    }

    if (Object.prototype.hasOwnProperty.call(AUDIO_KINDS, ext)) {
      return {
        iconSvg: get('file-audio'),
        categoryClass: 'icon-media',
        kindLabel: AUDIO_KINDS[ext]
      };
    }

    if (Object.prototype.hasOwnProperty.call(VIDEO_KINDS, ext)) {
      return {
        iconSvg: get('file-video'),
        categoryClass: 'icon-media',
        kindLabel: VIDEO_KINDS[ext]
      };
    }

    if (ext === 'pdf') {
      return {
        iconSvg: get('file-pdf'),
        categoryClass: 'icon-pdf',
        kindLabel: 'PDF Document'
      };
    }

    if (Object.prototype.hasOwnProperty.call(ARCHIVE_KINDS, ext)) {
      return {
        iconSvg: get('file-archive'),
        categoryClass: 'icon-archive',
        kindLabel: ARCHIVE_KINDS[ext]
      };
    }

    if (ext === 'ipa' || ext === 'dmg' || ext === 'pkg') {
      var appleLabel =
        ext === 'ipa'
          ? 'iOS App Package'
          : ext === 'dmg'
            ? 'macOS Disk Image'
            : 'macOS Installer Package';
      return {
        iconSvg: get('file-apple'),
        categoryClass: 'icon-apple',
        kindLabel: appleLabel
      };
    }

    if (ext === 'apk') {
      return {
        iconSvg: get('file-android'),
        categoryClass: 'icon-android',
        kindLabel: 'Android App Package'
      };
    }

    if (ext === 'exe' || ext === 'msi') {
      return {
        iconSvg: get('file-windows'),
        categoryClass: 'icon-doc',
        kindLabel: ext === 'msi' ? 'Windows Installer' : 'Windows Executable'
      };
    }

    if (ext === 'txt' || ext === 'log' || ext === 'csv') {
      var docLabel =
        ext === 'csv'
          ? 'CSV Spreadsheet'
          : ext === 'log'
            ? 'Log Document'
            : 'Plain Text Document';
      return {
        iconSvg: get('file-text'),
        categoryClass: 'icon-doc',
        kindLabel: docLabel
      };
    }

    return {
      iconSvg: get('file-text'),
      categoryClass: 'icon-doc',
      kindLabel: ext ? ext.toUpperCase() + ' Document' : 'Document'
    };
  }

  GHS.icons = {
    get: get,
    forFile: forFile
  };
})(typeof window !== 'undefined' ? window : globalThis);
