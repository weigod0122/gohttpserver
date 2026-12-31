// Run against the compiled, embedded UI. Only temporary fixtures are changed.
'use strict';
const { chromium } = require('playwright-core');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

function makeFixtures(root) {
  for (const name of ['child', 'large', 'results']) fs.mkdirSync(path.join(root, name));
  function write(name, text) { fs.writeFileSync(path.join(root, name), text); }
  write('same.txt', 'parent');
  write('child/same.txt', 'child');
  write('child/README.md', '# Preview\n\n[Parent](../same.txt)\n\n- [x] done');
  write('.hidden', 'hidden');
  write('large.md', 'x'.repeat(1024 * 1024 + 1));
  for (let i = 0; i < 51; i++) write('results/.match-' + i, 'hidden');
  for (let i = 0; i < 107; i++) {
    const name = 'results/match' + String(i).padStart(3, '0') + '.log';
    write(name, 'x'.repeat(i + 1));
    fs.utimesSync(path.join(root, name), 1700000000, 1700000000 - i);
  }
  for (let i = 0; i < 3000; i++) write('large/text-' + i + '.txt', 'demo');
}

function getAddress(server) {
  return new Promise((resolve, reject) => {
    let logs = '';
    server.once('error', reject);
    server.once('exit', () => reject(new Error('Failed to start server\n' + logs)));
    const timeout = setTimeout(() => reject(new Error('No listening address\n' + logs)), 10000);
    server.stderr.on('data', chunk => {
      logs = (logs + chunk).slice(-4096);
      const match = logs.match(/listening on (127\.0\.0\.1:\d+) /);
      if (match) {
        clearTimeout(timeout);
        resolve('http://' + match[1] + '/files/');
      }
    });
    timeout.unref();
  });
}

async function checkUI(page, url, root) {
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('response', res => {
    if (res.url().includes('/-/assets/') && !res.ok()) errors.push(res.url());
  });
  page.setDefaultTimeout(8000);
  const visible = selector => page.locator(selector).first().waitFor();
  const link = name => page.locator('.ghs-file-link[href="/files/' + name + '"]');
  const row = name => page.locator('.ghs-row').filter({ has: link(name) });
  const sheetTitle = page.locator('#ghs-sheet-title');
  await page.goto(url);
  await link('child/').waitFor();

  // Pause the new directory response, then try the stale row and keyboard.
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  await page.route('**/files/child/?json=true', async route => {
    await gate;
    await route.continue();
  }, { times: 1 });
  const requests = [];
  page.on('request', req => { if (req.method() === 'DELETE') requests.push(req.url()); });
  await row('same.txt').locator('.ghs-file-link').focus();
  const oldDelete = await row('same.txt').locator('[data-action="delete"]').elementHandle();
  await link('child/').click();
  assert.equal(await page.locator('.ghs-row').count(), 0);
  assert.ok(await page.locator('#ghs-btn-upload').isHidden());
  await oldDelete.evaluate(btn => btn.dispatchEvent(new MouseEvent('click', { altKey: true, bubbles: true })));
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Space');
  assert.equal(await sheetTitle.count(), 0);
  release();
  await link('child/same.txt').waitFor();
  assert.deepEqual(requests, []);
  await row('child/same.txt').locator('[data-action="delete"]').click();
  assert.match(await sheetTitle.innerText(), /\/child\/same\.txt/);
  await page.keyboard.press('Escape');
  assert.equal(fs.readFileSync(path.join(root, 'child/same.txt'), 'utf8'), 'child');

  await visible('#ghs-readme-section .markdown-body a');
  assert.equal(await page.locator('#ghs-readme-section .markdown-body a').getAttribute('href'), url + 'same.txt');
  await row('child/README.md').locator('[data-action="quicklook"]').click();
  await visible('[data-ql-stage] .markdown-body input:disabled');
  assert.equal(await page.locator('[data-ql-stage] .markdown-body a').getAttribute('href'), url + 'same.txt');
  await page.keyboard.press('Escape');
  await page.goto(url + 'child/README.md?raw=false');
  await visible('#ghs-standalone-section .markdown-body a');
  assert.equal(await page.locator('#ghs-standalone-section .markdown-body a').getAttribute('href'), url + 'same.txt');
  await page.locator('[data-standalone-action="back"]').click();
  await link('child/README.md').focus();
  await page.keyboard.press('ArrowDown');
  assert.equal(await page.evaluate(() => document.activeElement.pathname), '/files/child/same.txt');
  await page.locator('[data-sort="name"]').click();
  assert.equal(await page.locator('.ghs-row.is-selected .ghs-file-link').getAttribute('href'), '/files/child/same.txt');

  // Test the HTTP contract even when a proxy returns a successful login page.
  for (const body of ['<html>Sign in</html>', '{}', '{"success":false}']) {
    await page.route('**/files/child/**', route => route.fulfill({status: 200, body}), {times: 3});
    const results = await page.evaluate(async () => {
      const api = window.GHS.api;
      const file = new File(['contents'], 'fake.txt');
      const dir = location.pathname;
      const writes = [api.createDirectory(dir, 'fake'), api.uploadFile(dir, file).promise, api.deleteItem(dir + 'fake.txt')];
      return (await Promise.allSettled(writes)).map(result => result.status);
    });
    assert.deepEqual(results, ['rejected', 'rejected', 'rejected']);
  }
  await page.locator('#ghs-btn-mkdir').click();
  await page.locator('[data-mkdir-input]').fill('new folder');
  await page.locator('[data-mkdir-submit]').click();
  await link('child/new%20folder/').waitFor();
  await page.locator('#ghs-btn-upload').click();
  await page.locator('[data-upload-input]').setInputFiles({name: 'upload.txt', mimeType: 'text/plain', buffer: Buffer.from('yes')});
  await visible('.ghs-upload-item.is-done');
  await page.locator('[data-upload-done]').click();
  await row('child/upload.txt').locator('[data-action="delete"]').click();
  await page.locator('[data-delete-confirm]').click();
  await link('child/upload.txt').waitFor({state: 'detached'});
  assert.equal(fs.existsSync(path.join(root, 'child/upload.txt')), false);
  assert.equal(requests.at(-1), url + 'child/upload.txt');

  // Failed navigation must not restore writable rows or permissions.
  await page.route('**/files/?json=true', route => route.fulfill({status: 403, body: 'Denied'}), { times: 1 });
  await page.locator('#ghs-brand-link').click();
  await visible('#ghs-state-container [role="alert"]');
  assert.equal(await page.locator('.ghs-row').count(), 0);
  assert.ok(await page.locator('#ghs-btn-mkdir').isHidden());
  await page.goBack();
  await link('child/same.txt').waitFor();
  await page.goForward();
  await link('same.txt').waitFor();

  await row('large.md').locator('[data-action="quicklook"]').click();
  await visible('[data-ql-stage] .ghs-preview-notice a[download]');
  await page.keyboard.press('Escape');
  await page.goto(url + 'large.md?raw=false');
  await visible('#ghs-standalone-section .ghs-preview-notice a[download]');

  await page.goto(url + 'results/?search=match');
  await visible('[data-page="next"]');
  assert.equal(await page.locator('.ghs-row').count(), 50);
  await page.locator('[data-page="next"]').click();
  await visible('[data-page="prev"]');
  // Sorting from page two must restart at the first globally sorted result.
  await page.locator('[data-sort="size"]').click();
  const sorted = [];
  for (let i = 0; i < 3; i++) {
    if (i) await page.locator('[data-page="next"]').click();
    await visible('[data-page="prev"]');
    assert.equal(await page.locator('#ghs-pager [role="status"]').textContent(), 'Page ' + (i + 1));
    sorted.push(...await page.locator('.ghs-file-name').allTextContents());
  }
  assert.deepEqual(sorted, Array.from({length: 107}, (_, i) =>
    'match' + String(106 - i).padStart(3, '0') + '.log'));
  const firstResult = async name => {
    await visible('[data-row-open="0"]');
    assert.equal(await page.locator('[data-row-open="0"] .ghs-file-name').innerText(), name);
  };
  await page.locator('[data-sort="size"]').click();
  await firstResult('match000.log');
  await page.locator('[data-sort="mtime"]').click();
  await firstResult('match000.log');
  await page.locator('[data-sort="mtime"]').click();
  await firstResult('match106.log');
  await page.locator('[data-page="next"]').click();
  await firstResult('match056.log');
  await page.locator('[data-page="prev"]').click();
  await firstResult('match106.log');
  await page.locator('[data-sort="name"]').click();
  await firstResult('match000.log');
  await page.locator('[data-page="next"]').click();
  await firstResult('match050.log');
  await page.setViewportSize({width: 390, height: 844});
  await page.locator('#ghs-btn-more').click();
  await page.locator('#ghs-sort').selectOption('size-desc');
  await firstResult('match106.log');
  await page.setViewportSize({width: 1280, height: 860});
  await page.locator('[data-sort="name"]').click();
  await firstResult('match000.log');
  await page.locator('#ghs-btn-hidden').click();
  await visible('.ghs-file-link[href^="/files/results/.match"]');

  await page.goto(url + 'large/');
  await visible('[data-page="next"]');
  assert.equal(await page.locator('.ghs-row').count(), 100);
  assert.ok(await page.locator('*').count() < 6000);
  const times = [];
  for (let i = 0; i < 3; i++) {
    times.push(await page.evaluate(async () => {
      const start = performance.now();
      document.querySelector('[data-sort="size"]').click();
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      return Math.round(performance.now() - start);
    }));
  }
  console.log('3000 items, sort including two animation frames (ms):', times);
  await page.locator('[data-row-open="99"]').focus();
  await page.keyboard.press('ArrowDown');
  assert.equal(await page.evaluate(() => document.activeElement.dataset.rowOpen), '100');
  await page.locator('[data-page="prev"]').click();
  await visible('[data-row-open="0"]');

  await page.setViewportSize({width: 390, height: 844});
  await page.goto(url);
  await link('child/').waitFor();
  assert.ok(await page.locator('.ghs-toolbar').evaluate(el => el.offsetHeight) < 150);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await page.locator('#ghs-btn-more').click();
  await page.locator('#ghs-sort').selectOption('mtime-desc');
  assert.equal(await page.locator('[data-sort="mtime"]').evaluate(el => el.parentNode.getAttribute('aria-sort')), 'descending');
  await page.locator('#ghs-btn-more').click();
  await page.locator('#ghs-btn-phone-qr').click();
  await page.waitForFunction(() => document.querySelector('[data-qr-canvas]')?.getContext('2d').getImageData(0, 0, 1, 1).data[3] === 255);
  await page.keyboard.press('Escape');
  await row('same.txt').locator('[data-action="mobile-more"]').click();
  await page.locator('[data-act="delete"]').click();
  assert.match(await sheetTitle.innerText(), /\/same\.txt/);
  await page.keyboard.press('Escape');
  assert.deepEqual(errors, []);
}

async function run() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ghs-ui-'));
  let browser, server;
  try {
    makeFixtures(root);
    server = spawn(path.resolve(process.env.GHS_BIN || 'bin/gohttpserver'), [
      '--addr', '127.0.0.1:0', '--prefix', '/files', '--root', root, '--upload', '--delete'
    ], {stdio: ['ignore', 'ignore', 'pipe']});
    const url = await getAddress(server);
    browser = await chromium.launch({executablePath: process.env.CHROME_PATH});
    const page = await browser.newPage({viewport: {width: 1280, height: 860}});
    await checkUI(page, url, root);
    console.log('UI regression passed');
  } finally {
    if (browser) await browser.close();
    if (server && server.exitCode === null && server.pid) {
      const closed = once(server, 'exit');
      server.kill();
      await closed;
    }
    fs.rmSync(root, {recursive: true, force: true});
  }
}
run().catch(err => { console.error(err); process.exitCode = 1; });
