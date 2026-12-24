import { canonicalOrigin, parseConnectionQuery } from './protocol.js';

export function mountConnectPage({ window: popup = window, request = popup.fetch.bind(popup), document: page = popup.document } = {}) {
  const session = parseConnectionQuery(popup.location.href);
  const status = page.querySelector('#connectionStatus');
  const origin = page.querySelector('#connectionOrigin');
  const account = page.querySelector('#connectionAccount');
  const approve = page.querySelector('#approveConnection');
  const login = page.querySelector('#discordLogin');
  const cancel = page.querySelector('#cancelConnection');
  const expiry = page.querySelector('#authorizationExpiry');
  const title = page.querySelector('#connectionTitle');
  const details = page.querySelector('#connectionDetails');
  const summary = page.querySelector('#permissionSummary');
  function finish(connected) {
    title.textContent = connected ? '已连接，可以选图了' : '已取消连接';
    details.hidden = summary.hidden = approve.hidden = login.hidden = true;
    cancel.className = 'primary-button';
    cancel.textContent = '关闭窗口，返回编辑器';
    explain('如果窗口没有自动关闭，请关闭此标签页，回到刚才的编辑器。');
    cancel.focus();
    popup.close();
  }
  let disposed = false, busy = false, inspected = false, approved = false, inspectedAccountId;
  function explain(message) { status.textContent = message; }
  async function auth(action) {
    const response = await request('/api/charinfo-upload/auth', { method: 'POST', credentials: 'same-origin', cache: 'no-store',
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action, connectionId: session.connectionId,
        ...(action === 'approve' ? { accountId: inspectedAccountId } : {}) }) });
    let data = {};
    try { data = await response.json(); } catch {}
    if (!response.ok) throw Object.assign(new Error('Authorization failed'), { code: data.code });
    return data;
  }
  async function inspect() {
    inspected = false; approve.disabled = approve.hidden = details.hidden = summary.hidden = true;
    try {
      const data = await auth('inspect');
      if (disposed) return;
      if (!canonicalOrigin(data.parentOrigin) || data.parentOrigin !== session.parentOrigin || typeof data.accountName !== 'string'
          || typeof data.accountId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(data.accountId)) throw new Error('Wrong connection');
      inspectedAccountId = data.accountId;
      origin.textContent = data.parentOrigin;
      account.textContent = data.accountName;
      details.hidden = summary.hidden = approve.hidden = false;
      inspected = true; approve.disabled = false;
      explain('确认后自动返回编辑器选图。');
    } catch (error) {
      if (disposed) return;
      if (error.code === 'SIGN_IN_REQUIRED') {
        const returnUrl = new URL(popup.location.href);
        returnUrl.searchParams.set('login_attempted', '1');
        login.href = `/api/auth/discord?${new URLSearchParams({ returnTo: `${returnUrl.pathname}${returnUrl.search}` })}`;
        login.hidden = false;
        explain('请用 Discord 登录，再确认是否允许编辑器上传。');
        if (new URL(popup.location.href).searchParams.get('login_attempted') !== '1') {
          explain('正在前往 Discord 登录…');
          popup.location.replace(login.href);
        }
      } else explain('连接无效或已过期。请返回编辑器重新连接。');
    }
  }
  approve.addEventListener('click', async () => {
    if (disposed || busy || !inspected || approve.disabled) return;
    busy = true; approve.disabled = true; cancel.disabled = true; approve.setAttribute('aria-busy', 'true');
    try {
      const granted = await auth('approve');
      if (!disposed) {
        approved = true;
        if (Number.isFinite(granted.grantExpiresAt)) expiry.textContent = `授权截止：${new Date(granted.grantExpiresAt).toLocaleString('zh-CN')}。此期限不会随使用自动延长。`;
        cancel.disabled = false;
        finish(true);
      }
    } catch (error) {
      if (!disposed && error.code === 'ACCOUNT_CHANGED') {
        await inspect();
        if (inspected) explain('登录账号已更换。请重新核对上方账号，再决定是否允许连接。');
      } else if (!disposed) { inspected = false; explain('授权未完成。请回到编辑器重新连接，草稿和所选文件会保留。'); }
    } finally { busy = false; cancel.disabled = false; approve.removeAttribute('aria-busy'); }
  });
  cancel.addEventListener('click', async () => {
    if (approved || disposed || !session) { popup.close(); return; }
    if (disposed || busy) return;
    busy = true; approve.disabled = true; cancel.disabled = true;
    try {
      if (!approved && session) await auth('deny');
      disposed = true; inspected = false;
      cancel.disabled = false;
      finish(false);
    } catch { explain('取消尚未确认。请重试，或回到编辑器点击“取消操作”。'); }
    finally { busy = false; cancel.disabled = false; }
  });
  popup.addEventListener('pagehide', () => { disposed = true; inspected = false; approve.disabled = true; });
  if (!session) { explain('连接参数无效。请返回编辑器重新连接。'); return; }
  void inspect();
}
