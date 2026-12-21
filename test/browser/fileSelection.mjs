import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.CHARINFO_PLAYWRIGHT_MODULE || 'playwright');
const origin = 'https://imgbed-files.test';
const assets = new URL('../../frontend-dist/', import.meta.url);
const files = ['one', 'two'].map(name => ({ id: `users/fixture/${name}.png`, file_type: 'image/png' }));

for (const [width, colorScheme] of [[1366, 'light'], [390, 'dark']]) {
  test(`My Files keeps keyboard focus through batch selection at ${width}px`, async () => {
    const browser = await chromium.launch({ channel: 'chrome', args: ['--disable-background-networking'] });
    try {
      const page = await browser.newPage({ viewport: { width, height: 820 }, colorScheme, serviceWorkers: 'block' });
      page.setDefaultTimeout(4000);
      const errors = [];
      page.on('pageerror', error => errors.push(error.message));
      await page.route('**/*', route => {
        const request = route.request();
        const url = new URL(request.url());
        if (url.origin !== origin || request.method() !== 'GET') {
          errors.push('Unexpected external or non-GET request');
          return route.abort();
        }
        const path = url.pathname;
        if (path === '/api/user/me') return route.fulfill({ json: { user: { id: 'fixture', username: 'Demo', role: 'member' } } });
        if (path === '/api/user/files') return route.fulfill({ json: { files } });
        if (path === '/api/user/albums') return route.fulfill({ json: { albums: [] } });
        if (path === '/api/userConfig') return route.fulfill({ json: {} });
        if (path.startsWith('/thumb/') || path.startsWith('/file/')) {
          return route.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="200" height="200"/>' });
        }
        const asset = new URL(path === '/account/' ? 'account/index.html' : path.slice(1), assets);
        if (!asset.href.startsWith(assets.href) || !/\.(html|js|css|svg|png|woff2)$/.test(asset.pathname)) {
          errors.push(path);
          return route.abort();
        }
        return route.fulfill({ path: fileURLToPath(asset) });
      });
      await page.goto(origin + '/account/');
      const press = key => page.keyboard.press(key);
      const toggle = page.locator('#toggleSelectionMode');
      const frames = page.locator('.media-frame');
      const boxes = page.locator('.media-select');
      const count = page.locator('.selection-copy strong');
      const focused = locator => locator.evaluate(el => el === document.activeElement && el.matches(':focus-visible'));
      async function tabTo(locator, key = 'Tab') {
        for (let i = 0; i < 35; i++) {
          await press(key);
          if (await focused(locator)) return;
        }
        assert.fail(`Could not reach ${locator} with ${key}`);
      }
      await frames.first().waitFor();
      await tabTo(frames.first());
      await press('Enter');
      await page.locator('[data-media-viewer-stage]').waitFor();
      await press('Escape');
      assert.ok(await focused(frames.first()));
      await tabTo(toggle, 'Shift+Tab');
      await press('Space');
      await boxes.first().waitFor();
      assert.ok(await focused(toggle));
      await tabTo(boxes.first());
      await press('Space');
      assert.equal(await count.innerText(), '已选择 1 项');
      assert.ok(await focused(boxes.first()));
      assert.ok(await boxes.first().isChecked());
      assert.equal(await frames.first().evaluate(el => getComputedStyle(el, '::after').borderTopWidth), '3px');
      await press('Tab');
      assert.ok(await focused(boxes.last()));
      await press('Space');
      assert.equal(await count.innerText(), '已选择 2 项');
      await press('Space');
      assert.ok(await focused(boxes.last()));
      await press('Shift+Tab');
      await press('Space');
      assert.ok(await focused(boxes.first()));
      assert.equal(await count.isVisible(), false);
      await frames.last().click();
      assert.ok(await boxes.last().isChecked());
      assert.equal(await count.innerText(), '已选择 1 项');
      await page.locator('#clearSelection').click();
      assert.equal(await boxes.last().isChecked(), false);
      await toggle.click();
      assert.equal(await boxes.count(), 0);
      await tabTo(frames.first());
      assert.deepEqual(errors, []);
    } finally {
      await browser.close();
    }
  });
}
