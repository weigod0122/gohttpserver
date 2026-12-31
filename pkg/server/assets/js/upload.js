// The upload queue lives only for the duration of its sheet.
(function () {
  'use strict';

  var MAX_CONCURRENT_UPLOADS = 3;

  function escapeHtml(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function isZipFilename(name) {
    return /\.zip$/i.test(String(name || ''));
  }

  function openUpload(targetDir, destLabel, onComplete, mountSheet, closeAll) {
    var html =
      '<div class="ghs-sheet-grabber" aria-hidden="true"></div>' +
      '<div class="ghs-sheet-header">' +
        '<div class="ghs-sheet-heading">' +
          '<div class="ghs-sheet-heading-text">' +
            '<h2 id="ghs-sheet-title" class="ghs-sheet-title">Upload Files</h2>' +
            '<p class="ghs-sheet-subtitle">Destination: ' + escapeHtml(destLabel) + '</p>' +
          '</div>' +
        '</div>' +
        '<button type="button" class="ghs-btn ghs-btn-ghost ghs-btn-icon ghs-sheet-close" data-ghs-sheet-close aria-label="Close Upload" title="Close">' +
          window.GHS.icons.get('close') +
        '</button>' +
      '</div>' +
      '<div class="ghs-sheet-body">' +
        '<div class="ghs-dropzone" data-upload-dropzone role="region" aria-label="File Drop Zone">' +
          '<div aria-hidden="true" style="margin-bottom:0.375rem;">' + window.GHS.icons.get('upload') + '</div>' +
          '<div style="font-weight:600;font-size:0.9375rem;color:var(--text-primary);">Drag and drop files here</div>' +
          '<div style="font-size:0.8125rem;color:var(--text-secondary);margin:0.25rem 0 0.75rem;">or select files from your device</div>' +
          '<button type="button" class="ghs-btn ghs-btn-secondary" data-upload-choose>' +
            '<span>Choose Files</span>' +
          '</button>' +
          '<input type="file" multiple hidden data-upload-input tabindex="-1" aria-hidden="true">' +
        '</div>' +
        '<label class="ghs-toggle-row" for="ghs-upload-unzip-toggle">' +
          '<span>Extract ZIP archives after upload' +
            '<small class="ghs-unzip-help">Extraction stops if a file already exists. Existing files are kept.</small>' +
          '</span>' +
          '<input id="ghs-upload-unzip-toggle" type="checkbox" data-upload-unzip>' +
        '</label>' +
        '<div class="ghs-upload-list" data-upload-list aria-live="polite"></div>' +
      '</div>' +
      '<div class="ghs-sheet-footer">' +
        '<button type="button" class="ghs-btn ghs-btn-secondary" data-upload-cancel>Cancel</button>' +
        '<button type="button" class="ghs-btn ghs-btn-primary" data-upload-done>Done</button>' +
      '</div>';

    var tasks = [];
    var activeCount = 0;
    var completedInBatch = 0;
    var isDisposed = false;

    function abortAllPending() {
      tasks.forEach(function (t) {
        if (t.status === 'queued') {
          t.status = 'cancelled';
        } else if (t.status === 'uploading' && typeof t.abort === 'function') {
          try { t.abort(); } catch (_e) { /* noop */ }
        }
      });
    }

    var mounted = mountSheet({
      sizeClass: 'ghs-sheet-md',
      role: 'dialog',
      html: html,
      initialFocusSelector: '[data-upload-choose]',
      onCleanup: function () {
        isDisposed = true;
        abortAllPending();
        notifyBatchCompleted();
      }
    });
    if (!mounted) return;

    var sheet = mounted.sheet;
    var dropzone = sheet.querySelector('[data-upload-dropzone]');
    var chooseBtn = sheet.querySelector('[data-upload-choose]');
    var fileInput = sheet.querySelector('[data-upload-input]');
    var unzipCheckbox = sheet.querySelector('[data-upload-unzip]');
    var listEl = sheet.querySelector('[data-upload-list]');
    var cancelBtn = sheet.querySelector('[data-upload-cancel]');
    var doneBtn = sheet.querySelector('[data-upload-done]');

    function notifyBatchCompleted() {
      if (completedInBatch <= 0) return;
      var count = completedInBatch;
      completedInBatch = 0;
      onComplete();
      window.GHS.toast.show(
        count === 1 ? 'Uploaded 1 file' : ('Uploaded ' + count + ' files'),
        'success'
      );
    }

    function updateFooterButtons() {
      if (isDisposed) return;
      if (activeCount > 0) {
        doneBtn.disabled = true;
        doneBtn.textContent = 'Uploading…';
      } else {
        doneBtn.disabled = false;
        doneBtn.textContent = 'Done';
      }
    }

    function updateTaskDom(task) {
      if (!task.el || isDisposed) return;
      task.el.classList.toggle('is-error', task.status === 'error');
      task.el.classList.toggle('is-done', task.status === 'done');
      task.el.classList.toggle('is-complete', task.status === 'done');

      var fill = task.el.querySelector('.ghs-progress-fill');
      var track = task.el.querySelector('.ghs-progress-track');
      var statusEl = task.el.querySelector('[data-task-status]');
      var pctEl = task.el.querySelector('[data-task-pct]');
      var actionSlot = task.el.querySelector('[data-task-action]');

      if (fill) {
        fill.style.width = task.progress + '%';
        fill.classList.toggle('is-complete', task.status === 'done');
        fill.classList.toggle('is-error', task.status === 'error');
      }
      if (track) track.setAttribute('aria-valuenow', String(task.progress));
      if (pctEl) pctEl.textContent = task.progress + '%';

      if (statusEl) {
        if (task.status === 'queued') {
          statusEl.textContent = 'Waiting in queue…';
        } else if (task.status === 'uploading') {
          statusEl.textContent = task.progress < 100 ? 'Uploading…'
            : (task.unzip ? 'Extracting ZIP archive…' : 'Processing on server…');
        } else if (task.status === 'done') {
          statusEl.textContent = task.unzip ? 'Uploaded & extracted' : 'Completed';
        } else if (task.status === 'cancelled') {
          statusEl.textContent = 'Cancelled';
        } else if (task.status === 'error') {
          statusEl.textContent = task.error || 'Upload failed';
        }
      }

      if (actionSlot && task.renderedActionState !== task.status) {
        task.renderedActionState = task.status;
        actionSlot.innerHTML = '';
        if (task.status === 'queued' || task.status === 'uploading') {
          var abortBtn = document.createElement('button');
          abortBtn.type = 'button';
          abortBtn.className = 'ghs-btn ghs-btn-ghost ghs-btn-sm';
          abortBtn.setAttribute('aria-label', 'Cancel upload of ' + task.file.name);
          abortBtn.textContent = 'Cancel';
          abortBtn.addEventListener('click', function () {
            cancelTask(task);
          });
          actionSlot.appendChild(abortBtn);
        } else if (task.status === 'error' || task.status === 'cancelled') {
          if (!task.validationError) {
            var retryBtn = document.createElement('button');
            retryBtn.type = 'button';
            retryBtn.className = 'ghs-btn ghs-btn-secondary ghs-btn-sm';
            retryBtn.setAttribute('aria-label', 'Retry upload of ' + task.file.name);
            retryBtn.textContent = 'Retry';
            retryBtn.addEventListener('click', function () {
              retryTask(task);
            });
            actionSlot.appendChild(retryBtn);
          }
        }
      }
    }

    function cancelTask(task) {
      if (task.status === 'queued') {
        task.status = 'cancelled';
        task.progress = 0;
        updateTaskDom(task);
      } else if (task.status === 'uploading' && typeof task.abort === 'function') {
        task.status = 'cancelled';
        try { task.abort(); } catch (_e) { /* noop */ }
        updateTaskDom(task);
      }
    }

    function retryTask(task) {
      task.status = 'queued';
      task.progress = 0;
      task.error = '';
      task.unzip = Boolean(unzipCheckbox.checked && isZipFilename(task.file.name));
      updateTaskDom(task);
      pumpQueue();
    }

    function pumpQueue() {
      if (isDisposed) return;
      while (activeCount < MAX_CONCURRENT_UPLOADS) {
        var next = null;
        for (var i = 0; i < tasks.length; i++) {
          if (tasks[i].status === 'queued') {
            next = tasks[i];
            break;
          }
        }
        if (!next) break;
        startTask(next);
      }
      updateFooterButtons();
      if (activeCount === 0 && completedInBatch > 0) {
        notifyBatchCompleted();
      }
    }

    function startTask(task) {
      task.status = 'uploading';
      task.progress = 0;
      task.unzip = Boolean(unzipCheckbox.checked && isZipFilename(task.file.name));
      activeCount += 1;
      updateTaskDom(task);
      updateFooterButtons();

      var handle = window.GHS.api.uploadFile(targetDir, task.file, {
        unzip: task.unzip,
        onProgress: function (percent) {
          if (isDisposed || task.status !== 'uploading') return;
          task.progress = Math.max(0, Math.min(100, Math.round(Number(percent) || 0)));
          updateTaskDom(task);
        }
      });

      task.abort = handle.abort;

      handle.promise.then(function () {
        if (isDisposed) return;
        task.status = 'done';
        task.progress = 100;
        completedInBatch += 1;
        updateTaskDom(task);
      }).catch(function (err) {
        if (isDisposed) return;
        if (task.status === 'cancelled' || (err && (err.aborted || err.name === 'AbortError'))) {
          task.status = 'cancelled';
        } else {
          task.status = 'error';
          task.error = (err && err.message) ? err.message : 'Upload failed. Check permissions and try again.';
        }
        updateTaskDom(task);
      }).then(function () {
        if (isDisposed) return;
        activeCount = Math.max(0, activeCount - 1);
        task.abort = null;
        pumpQueue();
      });
    }

    function enqueueFiles(fileList) {
      if (!fileList || !fileList.length) return;
      for (var i = 0; i < fileList.length; i++) {
        var file = fileList[i];
        if (!file) continue;
        var validation = window.GHS.api.validateName(file.name);
        var iconMeta = window.GHS.icons.forFile({ name: file.name, type: 'file' });
        var task = {
          file: file,
          status: validation.valid ? 'queued' : 'error',
          validationError: !validation.valid,
          error: validation.valid ? '' : validation.error,
          progress: 0,
          unzip: Boolean(unzipCheckbox.checked && isZipFilename(file.name)),
          abort: null,
          el: null,
          renderedActionState: ''
        };

        var itemEl = document.createElement('div');
        itemEl.className = 'ghs-upload-item';
        itemEl.innerHTML =
          '<div class="ghs-upload-item-top">' +
            '<div class="ghs-upload-item-info">' +
              '<span class="ghs-file-icon ' + escapeHtml(iconMeta.categoryClass) + '" aria-hidden="true">' +
                iconMeta.iconSvg +
              '</span>' +
              '<span class="ghs-upload-item-name" title="' + escapeHtml(file.name) + '">' +
                escapeHtml(window.GHS.api.middleEllipsis(file.name, 44)) +
              '</span>' +
            '</div>' +
            '<div data-task-action></div>' +
          '</div>' +
          '<div class="ghs-progress-track" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0" aria-label="Upload progress for ' + escapeHtml(file.name) + '">' +
            '<div class="ghs-progress-fill" style="width:0%"></div>' +
          '</div>' +
          '<div class="ghs-upload-item-meta">' +
            '<span class="ghs-upload-status" data-task-status></span>' +
            '<span>' + escapeHtml(window.GHS.api.formatBytes(file.size)) + ' · <span data-task-pct>0%</span></span>' +
          '</div>';

        task.el = itemEl;
        listEl.appendChild(itemEl);
        tasks.push(task);
        updateTaskDom(task);
      }
      pumpQueue();
    }

    chooseBtn.addEventListener('click', function (e) {
      e.stopPropagation();
      fileInput.click();
    });

    dropzone.addEventListener('click', function (e) {
      if (e.target === chooseBtn || chooseBtn.contains(e.target) || e.target === fileInput) {
        return;
      }
      fileInput.click();
    });

    fileInput.addEventListener('change', function () {
      if (fileInput.files && fileInput.files.length) {
        enqueueFiles(fileInput.files);
        fileInput.value = '';
      }
    });

    var dragDepth = 0;
    dropzone.addEventListener('dragenter', function (e) {
      e.preventDefault();
      e.stopPropagation();
      dragDepth += 1;
      dropzone.classList.add('is-dragover');
    });

    dropzone.addEventListener('dragover', function (e) {
      e.preventDefault();
      e.stopPropagation();
      if (e.dataTransfer) {
        e.dataTransfer.dropEffect = 'copy';
      }
      dropzone.classList.add('is-dragover');
    });

    dropzone.addEventListener('dragleave', function (e) {
      e.preventDefault();
      e.stopPropagation();
      dragDepth = Math.max(0, dragDepth - 1);
      if (dragDepth === 0) {
        dropzone.classList.remove('is-dragover');
      }
    });

    dropzone.addEventListener('drop', function (e) {
      e.preventDefault();
      e.stopPropagation();
      dragDepth = 0;
      dropzone.classList.remove('is-dragover');
      if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length) {
        enqueueFiles(e.dataTransfer.files);
      }
    });

    unzipCheckbox.addEventListener('change', function () {
      var enabled = unzipCheckbox.checked;
      tasks.forEach(function (t) {
        if (t.status === 'queued') {
          t.unzip = Boolean(enabled && isZipFilename(t.file.name));
        }
      });
    });

    cancelBtn.addEventListener('click', function () {
      closeAll();
    });

    doneBtn.addEventListener('click', function () {
      if (activeCount > 0) return;
      notifyBatchCompleted();
      closeAll();
    });
  }

  window.GHS.upload = { open: openUpload };
})();
