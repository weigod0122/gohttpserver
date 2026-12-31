/*!
 * GoHTTPServer — API Client, Path Encoding & Formatting Utilities
 * Exposes window.GHS.api
 */
(function (root) {
  'use strict';

  var GHS = root.GHS = root.GHS || {};
  var UPLOAD_STAGING_PREFIX = '.gohttpserver-upload-';
  var ILLEGAL_NAME_RE = /[\\/:*<>|]/;

  function decodeSafe(segment) {
    try {
      return decodeURIComponent(segment);
    } catch (e) {
      return segment;
    }
  }

  function normalizePrefix(prefix) {
    var raw = arguments.length === 0
      ? (GHS.config && GHS.config.prefix ? GHS.config.prefix : '')
      : (prefix == null ? '' : String(prefix));
    var trimmed = raw.trim().replace(/\/+/g, '/');
    if (!trimmed || trimmed === '/') {
      return '';
    }
    if (trimmed.charAt(0) !== '/') {
      trimmed = '/' + trimmed;
    }
    return trimmed.replace(/\/+$/, '');
  }

  function encodePrefixSegments(prefix) {
    if (!prefix) {
      return '';
    }
    var segs = prefix.split('/').filter(Boolean).map(function (seg) {
      return encodeURIComponent(decodeSafe(seg));
    });
    return segs.length ? '/' + segs.join('/') : '';
  }

  function stripPrefix(pathname) {
    var rawPath = pathname == null ? '/' : String(pathname);
    var qIdx = rawPath.indexOf('?');
    if (qIdx !== -1) {
      rawPath = rawPath.slice(0, qIdx);
    }
    var hIdx = rawPath.indexOf('#');
    if (hIdx !== -1) {
      rawPath = rawPath.slice(0, hIdx);
    }
    rawPath = rawPath.replace(/\/+/g, '/');
    if (!rawPath || rawPath.charAt(0) !== '/') {
      rawPath = '/' + rawPath;
    }

    var prefix = normalizePrefix();
    if (!prefix) {
      return rawPath;
    }

    var encodedPrefix = encodePrefixSegments(prefix);

    if (rawPath === prefix || (encodedPrefix && rawPath === encodedPrefix)) {
      return '/';
    }
    if (rawPath.indexOf(prefix + '/') === 0) {
      return rawPath.slice(prefix.length);
    }
    if (encodedPrefix && rawPath.indexOf(encodedPrefix + '/') === 0) {
      return rawPath.slice(encodedPrefix.length);
    }
    return rawPath;
  }

  function buildItemUrl(dirPathname, relativeItemName) {
    var prefix = normalizePrefix();
    var encodedPrefix = encodePrefixSegments(prefix);
    var strippedDir = stripPrefix(dirPathname || '/');

    var dirSegments = strippedDir.split('/').filter(Boolean).map(function (seg) {
      return encodeURIComponent(decodeSafe(seg));
    });

    var relStr = relativeItemName == null ? '' : String(relativeItemName);
    var hasTrailingSlash = relStr.length > 0 && relStr.slice(-1) === '/';
    var itemSegments = relStr.split('/').filter(Boolean).map(function (seg) {
      return encodeURIComponent(seg);
    });

    var allSegments = dirSegments.concat(itemSegments);
    if (allSegments.length === 0) {
      return encodedPrefix + '/';
    }

    var url = encodedPrefix + '/' + allSegments.join('/');
    if (itemSegments.length === 0 || hasTrailingSlash) {
      return url + '/';
    }
    return url;
  }

  function buildRootItemUrl(rootRelativePath) {
    var prefix = normalizePrefix();
    var encodedPrefix = encodePrefixSegments(prefix);
    var relStr = rootRelativePath == null ? '' : String(rootRelativePath);
    var hasTrailingSlash = relStr.length > 1 && relStr.slice(-1) === '/';

    var segments = relStr.split('/').filter(Boolean).map(function (seg) {
      return encodeURIComponent(seg);
    });

    if (segments.length === 0) {
      return encodedPrefix + '/';
    }
    return encodedPrefix + '/' + segments.join('/') + (hasTrailingSlash ? '/' : '');
  }

  function buildDownloadUrl(dirPathname, relativeItemName) {
    var itemUrl = buildItemUrl(dirPathname, relativeItemName);
    return itemUrl + (itemUrl.indexOf('?') === -1 ? '?' : '&') + 'download=true';
  }

  function buildArchiveUrl(dirPathname, relativeDirName) {
    var dirUrl = buildItemUrl(dirPathname, relativeDirName);
    if (dirUrl.slice(-1) !== '/') {
      dirUrl += '/';
    }
    return dirUrl + '?op=archive';
  }

  function isMobileInstallable(filename) {
    return /\.(ipa|apk)$/i.test(String(filename || ''));
  }

  function getOrigin() {
    if (root.location && root.location.origin) {
      return root.location.origin;
    }
    if (root.location && root.location.protocol && root.location.host) {
      return root.location.protocol + '//' + root.location.host;
    }
    return '';
  }

  function buildInstallUrl(dirPathname, relativeItemName) {
    var origin = getOrigin();
    var relStr = relativeItemName == null ? '' : String(relativeItemName);
    var isIpa = /\.ipa$/i.test(relStr);

    if (isIpa) {
      var prefix = normalizePrefix();
      var encodedPrefix = encodePrefixSegments(prefix);
      var strippedDir = stripPrefix(dirPathname || '/');

      var dirSegments = strippedDir.split('/').filter(Boolean).map(function (seg) {
        return encodeURIComponent(decodeSafe(seg));
      });
      var itemSegments = relStr.split('/').filter(Boolean).map(function (seg) {
        return encodeURIComponent(seg);
      });

      var relDirAndFileEncoded = dirSegments.concat(itemSegments).join('/');
      return origin + encodedPrefix + '/-/ipa/link/' + relDirAndFileEncoded;
    }

    return origin + buildItemUrl(dirPathname, relStr);
  }

  function validateName(name) {
    var raw = name == null ? '' : String(name);
    var trimmed = raw.trim();

    if (!trimmed) {
      return { valid: false, error: 'Enter a name.' };
    }
    if (trimmed === '.' || trimmed === '..') {
      return { valid: false, error: 'Choose a name other than “.” or “..”.' };
    }
    if (ILLEGAL_NAME_RE.test(raw) || ILLEGAL_NAME_RE.test(trimmed)) {
      return { valid: false, error: 'Use a name without \\ / : * < > | characters.' };
    }
    if (trimmed.toLowerCase() === '.ghs.yml') {
      return { valid: false, error: 'This name is reserved for folder settings.' };
    }
    if (trimmed.toLowerCase().indexOf(UPLOAD_STAGING_PREFIX) === 0) {
      return {
        valid: false,
        error: 'Choose a name that does not start with “' + UPLOAD_STAGING_PREFIX + '”.'
      };
    }
    return { valid: true };
  }

  function formatBytes(bytes) {
    if (bytes == null || typeof bytes === 'boolean') {
      return '-';
    }
    var num = Number(bytes);
    if (!isFinite(num) || num < 0) {
      return '-';
    }
    if (num === 0) {
      return '0 B';
    }
    if (num < 1024) {
      return Math.round(num) + ' B';
    }
    var kb = num / 1024;
    if (kb < 1024) {
      if (kb < 10 && Math.round(kb * 10) % 10 !== 0) {
        return kb.toFixed(1) + ' KB';
      }
      return Math.round(kb) + ' KB';
    }
    var mb = kb / 1024;
    if (mb < 1024) {
      return mb.toFixed(1) + ' MB';
    }
    var gb = mb / 1024;
    if (gb < 1024) {
      return gb.toFixed(1) + ' GB';
    }
    var tb = gb / 1024;
    return tb.toFixed(2) + ' TB';
  }

  var absDateFormatter = null;
  var relDateFormatter = null;

  function getAbsFormatter() {
    if (!absDateFormatter && typeof Intl !== 'undefined' && Intl.DateTimeFormat) {
      try {
        absDateFormatter = new Intl.DateTimeFormat(undefined, {
          year: 'numeric',
          month: 'short',
          day: '2-digit',
          hour: '2-digit',
          minute: '2-digit'
        });
      } catch (e) {
        absDateFormatter = null;
      }
    }
    return absDateFormatter;
  }

  function getRelFormatter() {
    if (!relDateFormatter && typeof Intl !== 'undefined' && Intl.RelativeTimeFormat) {
      try {
        relDateFormatter = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' });
      } catch (e) {
        relDateFormatter = null;
      }
    }
    return relDateFormatter;
  }

  function pad2(n) {
    return n < 10 ? '0' + n : String(n);
  }

  function formatTime(ms, relative) {
    var ts = Number(ms);
    if (!ms || !isFinite(ts) || ts <= 0) {
      return '-';
    }
    var date = new Date(ts);
    if (isNaN(date.getTime())) {
      return '-';
    }

    if (relative) {
      var diffSec = Math.round((ts - Date.now()) / 1000);
      var absSec = Math.abs(diffSec);
      if (absSec < 45) {
        return 'Just now';
      }
      var rtf = getRelFormatter();
      var units = [
        { unit: 'year', sec: 31536000 },
        { unit: 'month', sec: 2592000 },
        { unit: 'day', sec: 86400 },
        { unit: 'hour', sec: 3600 },
        { unit: 'minute', sec: 60 }
      ];
      for (var i = 0; i < units.length; i++) {
        if (absSec >= units[i].sec || i === units.length - 1) {
          var count = Math.round(diffSec / units[i].sec);
          if (rtf) {
            return rtf.format(count, units[i].unit);
          }
          var absCount = Math.abs(count);
          var label = units[i].unit + (absCount === 1 ? '' : 's');
          return count <= 0 ? absCount + ' ' + label + ' ago' : 'in ' + absCount + ' ' + label;
        }
      }
    }

    var dtf = getAbsFormatter();
    if (dtf) {
      return dtf.format(date);
    }
    return (
      date.getFullYear() +
      '-' +
      pad2(date.getMonth() + 1) +
      '-' +
      pad2(date.getDate()) +
      ' ' +
      pad2(date.getHours()) +
      ':' +
      pad2(date.getMinutes())
    );
  }

  function middleEllipsis(str, maxLen) {
    if (str == null) {
      return '';
    }
    var s = String(str);
    var limit = typeof maxLen === 'number' && maxLen > 6 ? Math.floor(maxLen) : 44;
    if (s.length <= limit) {
      return s;
    }
    var dotIdx = s.lastIndexOf('.');
    var ext = dotIdx > 0 && s.length - dotIdx <= 12 ? s.slice(dotIdx) : '';
    var minTail = Math.min(limit - 3, Math.max(ext.length + 4, Math.floor((limit - 1) * 0.38)));
    var headLen = Math.max(2, limit - 1 - minTail);
    var tailLen = Math.max(1, limit - 1 - headLen);
    return s.slice(0, headLen) + '…' + s.slice(s.length - tailLen);
  }

  function buildHttpError(status, headerMsg, bodyText, fallbackMsg) {
    var msg = (headerMsg || bodyText || '').trim();
    // Prefer a human-readable error over raw JSON or a proxy login page.
    if (msg.charAt(0) === '{') {
      try {
        var body = JSON.parse(msg);
        msg = body.description || body.error || '';
      } catch (err) { msg = ''; }
    } else if (msg.charAt(0) === '<') {
      msg = '';
    }
    if (!msg) {
      if (status === 401) {
        msg = 'Authentication is required to continue.';
      } else if (status === 403) {
        msg = 'You do not have permission to perform this action.';
      } else if (status === 404) {
        msg = 'The requested file or folder could not be found.';
      } else {
        msg = fallbackMsg || 'Request failed (HTTP ' + status + ').';
      }
    }
    var err = new Error(msg);
    err.status = status;
    return err;
  }

  function ensureOkResponse(res, fallbackMsg) {
    if (res.ok) {
      return Promise.resolve(res);
    }
    var authHeader = res.headers && res.headers.get
      ? res.headers.get('x-auth-authentication-message')
      : '';
    return res.text().catch(function () {
      return '';
    }).then(function (bodyText) {
      throw buildHttpError(res.status, authHeader, bodyText, fallbackMsg);
    });
  }

  function listDirectory(pathname, searchQuery, showHidden, offset, sortField, sortAsc) {
    var dirUrl = buildItemUrl(pathname || '/', '');
    var queryParts = [];
    if (searchQuery != null && String(searchQuery).trim() !== '') {
      queryParts.push('hidden=' + Boolean(showHidden));
      queryParts.push('offset=' + (offset || 0));
      queryParts.push('sort=' + encodeURIComponent(sortField || 'name'));
      queryParts.push('order=' + (sortAsc === false ? 'desc' : 'asc'));
      queryParts.push('search=' + encodeURIComponent(String(searchQuery).trim()));
    }
    queryParts.push('json=true');

    var url = dirUrl + (dirUrl.indexOf('?') === -1 ? '?' : '&') + queryParts.join('&');
    return fetch(url, {
      method: 'GET',
      credentials: 'same-origin',
      cache: 'no-store',
      headers: { Accept: 'application/json' }
    })
      .then(function (res) {
        return ensureOkResponse(res, 'Unable to load folder contents.');
      })
      .then(function (res) {
        return res.json();
      })
      .then(function (data) {
        if (!data || !Array.isArray(data.files) || !data.auth) {
          throw new Error('No folder data returned. Check your sign-in and try again.');
        }
        var payload = data;
        var rawAuth = payload.auth;
        return {
          files: payload.files,
          hasMore: payload.hasMore === true,
          nextOffset: Number(payload.nextOffset) || 0,
          auth: {
            upload: rawAuth.upload === true,
            delete: rawAuth.delete === true
          }
        };
      });
  }

  function getFileInfo(itemUrl) {
    var base = String(itemUrl || '/');
    var url = base + (base.indexOf('?') === -1 ? '?' : '&') + 'op=info';
    return fetch(url, {
      method: 'GET',
      credentials: 'same-origin',
      cache: 'no-store',
      headers: { Accept: 'application/json' }
    })
      .then(function (res) {
        return ensureOkResponse(res, 'Unable to read item metadata.');
      })
      .then(function (res) {
        return res.json();
      });
  }

  function readPreview(itemUrl, maxBytes) {
    var limit = typeof maxBytes === 'number' && maxBytes > 0 ? maxBytes : 512 * 1024;
    return fetch(String(itemUrl || '/'), {
      method: 'GET',
      credentials: 'same-origin',
      cache: 'no-store'
    })
      .then(function (res) {
        return ensureOkResponse(res, 'Unable to load file preview.');
      })
      .then(function (res) {
        if (
          res.body &&
          typeof res.body.getReader === 'function' &&
          typeof TextDecoder !== 'undefined'
        ) {
          var reader = res.body.getReader();
          var decoder = new TextDecoder('utf-8');
          var chunks = [];
          var received = 0;

          function pump() {
            return reader.read().then(function (result) {
              if (result.done) {
                chunks.push(decoder.decode());
                return { text: chunks.join(''), truncated: false };
              }
              var value = result.value;
              if (received + value.byteLength > limit) {
                var remaining = limit - received;
                if (remaining > 0) {
                  chunks.push(decoder.decode(value.subarray(0, remaining), { stream: true }));
                }
                return Promise.resolve(reader.cancel()).catch(function () {}).then(function () {
                  // Do not flush an incomplete UTF-8 sequence at the boundary.
                  return { text: chunks.join(''), truncated: true };
                });
              }
              received += value.byteLength;
              chunks.push(decoder.decode(value, { stream: true }));
              return pump();
            });
          }

          return pump();
        }

        return res.blob().then(function (blob) {
          return blob.slice(0, limit).text().then(function (text) {
            return { text: text, truncated: blob.size > limit };
          });
        });
      });
  }

  function parseMutation(text) {
    var payload;
    try { payload = JSON.parse(text); } catch (_err) { /* unexpected response */ }
    if (!payload || payload.success !== true) {
      throw new Error((payload && payload.description) ||
        'The server did not confirm the change. Check your sign-in and refresh the folder.');
    }
    return payload;
  }

  function mutate(url, method, errorText) {
    return fetch(url, {
      method: method,
      credentials: 'same-origin',
      headers: { Accept: 'application/json' }
    }).then(function (res) {
      return ensureOkResponse(res, errorText);
    }).then(function (res) {
      return res.text();
    }).then(parseMutation);
  }

  function createDirectory(dirPathname, folderName) {
    var check = validateName(folderName);
    if (!check.valid) {
      return Promise.reject(new Error(check.error));
    }
    var trimmedName = String(folderName).trim();
    var targetUrl = buildItemUrl(dirPathname || '/', trimmedName);

    return mutate(targetUrl, 'POST', 'Unable to create folder.');
  }

  function uploadFile(dirPathname, file, options) {
    var opts = options || {};
    if (!file || !file.name) {
      return {
        promise: Promise.reject(new Error('Choose a file to upload.')),
        abort: function () {}
      };
    }

    var check = validateName(file.name);
    if (!check.valid) {
      return {
        promise: Promise.reject(new Error(check.error)),
        abort: function () {}
      };
    }

    var targetUrl = buildItemUrl(dirPathname || '/', '');
    var xhr = new XMLHttpRequest();

    var promise = new Promise(function (resolve, reject) {
      var formData = new FormData();
      formData.append('file', file);
      formData.append('filename', file.name);
      if (opts.unzip === true) {
        formData.append('unzip', 'true');
      }

      if (xhr.upload && typeof opts.onProgress === 'function') {
        xhr.upload.onprogress = function (evt) {
          if (evt && evt.lengthComputable && evt.total > 0) {
            var pct = Math.min(100, Math.max(0, Math.floor((evt.loaded / evt.total) * 100)));
            opts.onProgress(pct);
          }
        };
      }

      xhr.onload = function () {
        if (xhr.status >= 200 && xhr.status < 300) {
          try {
            resolve(parseMutation(xhr.responseText));
          } catch (err) {
            reject(err);
          }
        } else {
          var authHeader = xhr.getResponseHeader
            ? xhr.getResponseHeader('x-auth-authentication-message')
            : '';
          reject(
            buildHttpError(
              xhr.status,
              authHeader,
              xhr.responseText,
              'Unable to upload “' + file.name + '”.'
            )
          );
        }
      };

      xhr.onerror = function () {
        reject(new Error('Network error while uploading “' + file.name + '”.'));
      };

      xhr.onabort = function () {
        var abortErr = new Error('Upload cancelled.');
        abortErr.aborted = true;
        reject(abortErr);
      };

      xhr.open('POST', targetUrl, true);
      xhr.setRequestHeader('Accept', 'application/json');
      xhr.withCredentials = true;
      xhr.send(formData);
    });

    return {
      promise: promise,
      abort: function () {
        try {
          xhr.abort();
        } catch (e) {}
      }
    };
  }

  function deleteItem(itemUrl) {
    if (!itemUrl) return Promise.reject(new Error('No item selected.'));
    return mutate(itemUrl, 'DELETE', 'Unable to delete item.');
  }

  function systemUrl(endpoint) {
    return encodePrefixSegments(normalizePrefix()) + '/-/' + endpoint;
  }

  // Lazy libraries are embedded in the binary and use versioned URLs.
  var scripts = {};
  function loadScript(name) {
    if (!scripts[name]) {
      scripts[name] = new Promise(function (resolve, reject) {
        var script = document.createElement('script');
        script.src = document.documentElement.dataset[name];
        script.onload = resolve;
        script.onerror = function () {
          delete scripts[name];
          script.remove();
          reject(new Error('Could not load ' + name + '.'));
        };
        document.head.appendChild(script);
      });
    }
    return scripts[name];
  }

  function getSysInfo() {
    return fetch(systemUrl('sysinfo'), {
      method: 'GET',
      credentials: 'same-origin',
      headers: { Accept: 'application/json' }
    })
      .then(function (res) {
        return ensureOkResponse(res, 'Unable to read server version.');
      })
      .then(function (res) {
        return res.json();
      })
      .then(function (data) {
        return { version: (data && data.version) ? String(data.version) : '' };
      });
  }

  function getCurrentUser() {
    var authType = (GHS.config && GHS.config.authType) ? String(GHS.config.authType) : '';
    if (authType !== 'openid' && authType !== 'oauth2-proxy') {
      return Promise.resolve(null);
    }

    return fetch(systemUrl('user'), {
      method: 'GET',
      credentials: 'same-origin',
      cache: 'no-store',
      headers: { Accept: 'application/json' }
    })
      .then(function (res) {
        if (!res.ok) {
          return null;
        }
        return res.json().catch(function () {
          return null;
        });
      })
      .then(function (user) {
        if (!user || typeof user !== 'object') {
          return null;
        }
        if (!user.email && !user.name && !user.nickName) {
          return null;
        }
        return {
          email: user.email || '',
          name: user.name || '',
          nickName: user.nickName || ''
        };
      })
      .catch(function () {
        return null;
      });
  }

  GHS.api = {
    normalizePrefix: normalizePrefix,
    stripPrefix: stripPrefix,
    buildItemUrl: buildItemUrl,
    buildRootItemUrl: buildRootItemUrl,
    buildDownloadUrl: buildDownloadUrl,
    buildArchiveUrl: buildArchiveUrl,
    buildInstallUrl: buildInstallUrl,
    isMobileInstallable: isMobileInstallable,
    validateName: validateName,
    formatBytes: formatBytes,
    formatTime: formatTime,
    middleEllipsis: middleEllipsis,
    listDirectory: listDirectory,
    getFileInfo: getFileInfo,
    readPreview: readPreview,
    systemUrl: systemUrl,
    loadScript: loadScript,
    createDirectory: createDirectory,
    uploadFile: uploadFile,
    deleteItem: deleteItem,
    getSysInfo: getSysInfo,
    getCurrentUser: getCurrentUser
  };
})(typeof window !== 'undefined' ? window : globalThis);
