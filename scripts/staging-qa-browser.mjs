import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const origin = 'https://imgbed-staging.uika.cc.cd';
const mode = process.argv[2] ?? '--headless';
if (process.argv.length > 3 || !['--headless', '--headed', '--help'].includes(mode)) {
  console.error('Usage: node scripts/staging-qa-browser.mjs [--headless|--headed] (credential via stdin)');
  process.exit(2);
}
if (mode === '--help') {
  console.log('Windows: run scripts/staging-qa-browser.ps1 [-Headed]. Chrome uses a fresh QA-only context.');
  process.exit(0);
}
if (process.stdin.isTTY) {
  console.error('Refusing interactive credential entry; use the DPAPI launcher or a secret-manager pipe.');
  process.exit(2);
}

// Do not expose request headers through Playwright debug logging or inherit
// CI credentials in Chrome's environment. The login request runs in Node.
delete process.env.DEBUG;
delete process.env.PWDEBUG;
const browserEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
  /^(?:path|home|userprofile|appdata|localappdata|programfiles(?:\(x86\))?|programdata|systemroot|windir|temp|tmp|tmpdir|lang|lc_.+|display|wayland_display|xdg_runtime_dir|xauthority|dbus_session_bus_address)$/i.test(key)));
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.CHARINFO_PLAYWRIGHT_MODULE || 'playwright');

async function login(context) {
  const input = readFileSync(0);
  let key = input.toString('utf8').trim();
  input.fill(0);
  try {
    if (!/^[0-9a-f]{64}$/.test(key)) throw new Error('Invalid staging credential format.');
    const response = await context.request.post(origin + '/api/auth/staging-qa', {
      headers: { Authorization: 'Bearer ' + key, Origin: origin }, maxRedirects: 0, timeout: 20000,
    }).catch(() => { throw new Error('Staging login request failed (connection or TLS).'); });
    if (!response.ok()) throw new Error('Staging login refused: HTTP ' + response.status());
  } finally {
    key = '';
  }
}

const browser = await chromium.launch({ channel: 'chrome', headless: mode !== '--headed', env: browserEnv });
try {
  const context = await browser.newContext();
  await login(context);
  const get = path => context.request.get(origin + path, { maxRedirects: 0 });
  const me = await get('/api/user/me');
  if (!me.ok()) throw new Error('Identity read failed: HTTP ' + me.status());
  const identity = await me.json();
  if (!identity.authenticated || identity.user?.id !== 'qa-staging-member' || identity.user.role !== 'member') {
    throw new Error('Expected the staging QA member, not a different identity or role.');
  }
  const files = await get('/api/user/files?limit=1');
  if (!files.ok() || !Array.isArray((await files.json()).files)) throw new Error('Member file list unavailable.');
  for (const path of ['/api/manage/list?count=1', '/api/admin/users']) {
    const denied = await get(path);
    if (![401, 403].includes(denied.status())) throw new Error(path + ': expected access denied; got HTTP ' + denied.status());
  }
  const page = await context.newPage();
  await page.goto(origin + '/account/?view=files', { waitUntil: 'domcontentloaded' });
  await page.getByRole('link', { name: '工作区首页', exact: true }).waitFor();
  await page.getByRole('heading', { name: '我的文件', exact: true }).waitFor();
  if (await page.getByRole('link', { name: /^(内容管理|成员管理|维护工具)$/ }).count()) {
    throw new Error('Administrator navigation unexpectedly visible to member.');
  }
  console.log('PASS: staging QA member signed in; files API and workspace available; management APIs denied.');
  const editor = await context.newPage();
  await editor.setViewportSize({ width: 390, height: 844 });
  const bridgeRequests = [];
  editor.on('request', request => {
    if (/^\/(api\/)?charinfo-upload\//.test(new URL(request.url()).pathname)) bridgeRequests.push(request.method());
  });
  await editor.goto(origin + '/editor/', { waitUntil: 'domcontentloaded' });
  await editor.locator('[data-panel=gallery]').click();
  await editor.getByRole('button', { name: '本地上传', exact: true }).click();
  await editor.locator('.upload-file-picker input:enabled').waitFor({ state: 'attached' });
  const albumList = editor.waitForResponse(response => response.url() === origin + '/api/user/albums');
  await editor.getByRole('button', { name: '我的图库', exact: true }).click();
  if (!(await albumList).ok()) throw new Error('Editor gallery list was unavailable.');
  await editor.locator('.account-picker[aria-busy="false"]').waitFor();
  if (bridgeRequests.length || await editor.locator('.picker-error').count()) throw new Error('Standalone editor account check failed.');
  await editor.close();
  console.log('PASS: website editor offers file selection and account galleries without ST authorization.');
  if (mode === '--headed') {
    console.log('QA Chrome ready. Close the QA workspace tab/window to end this isolated session.');
    await new Promise(resolve => {
      page.once('close', resolve);
      browser.once('disconnected', resolve);
      if (page.isClosed() || !browser.isConnected()) resolve();
    });
  }
} finally {
  await browser.close();
}
