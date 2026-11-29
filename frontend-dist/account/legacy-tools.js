import { setSitePageTitle } from '../site-config.js';
import { settingsNavigation } from './settings-navigation.js';
import './storage-settings.js';

const TOOL_ROUTES = {
  access: { key: 'access', frameKey: 'access', path: '/customerConfig', hash: '', title: '上传访问' },
  ...Object.fromEntries(settingsNavigation.map(({ key, title }) => [key, {
    key, title, native: 'storage-settings', path: '/systemConfig', hash: key.replace('system-', '#'),
  }])),
  'system-status': { key: 'system-status', frameKey: 'system-status', path: '/systemConfig', hash: '#status', title: '维护工具' },
};

const main = document.querySelector('#mainContent');
const appShell = document.querySelector('.app-shell');
const frames = new Map();
let host = null;
let nativeHost = null;
let activeTool = TOOL_ROUTES[new URL(location.href).searchParams.get('tool')] || null;

function toolFromHref(value) {
  let url;
  try { url = new URL(value, location.href); } catch { return null; }
  if (url.origin !== location.origin) return null;
  if (/^\/account\/?$/.test(url.pathname)) {
    return TOOL_ROUTES[url.searchParams.get('tool')] || null;
  }
  if (url.pathname === '/customerConfig') return TOOL_ROUTES.access;
  if (url.pathname !== '/systemConfig') return null;
  const hash = url.hash || '#status';
  return Object.values(TOOL_ROUTES).find(tool => tool.path === '/systemConfig' && tool.hash === hash) || TOOL_ROUTES['system-status'];
}

function accountTargetFromHref(value) {
  let url;
  try { url = new URL(value, location.href); } catch { return null; }
  return url.origin === location.origin && /^\/account\/?$/.test(url.pathname) ? url : null;
}

function ensureHost() {
  if (host) return host;
  host = document.createElement('section');
  host.className = 'legacy-tool-host';
  host.id = 'legacyToolHost';
  host.hidden = true;
  host.setAttribute('aria-label', '管理工具');
  appShell?.append(host);
  return host;
}

function ensureNativeHost() {
  if (nativeHost) return nativeHost;
  nativeHost = document.createElement('section');
  nativeHost.className = 'native-tool-host';
  nativeHost.id = 'nativeToolHost';
  nativeHost.hidden = true;
  nativeHost.setAttribute('aria-label', '管理工具');
  appShell?.append(nativeHost);
  return nativeHost;
}

function iframeSource(tool) {
  const url = new URL(tool.path, location.origin);
  url.searchParams.set('embedded', '1');
  url.hash = tool.hash;
  return `${url.pathname}${url.search}${url.hash}`;
}

function syncThemeIntoFrame(iframe) {
  try {
    const theme = document.documentElement.dataset.theme;
    if (theme) iframe.contentDocument?.documentElement?.setAttribute('data-theme', theme);
  } catch {}
}

function ensureFrame(tool) {
  if (frames.has(tool.frameKey)) return frames.get(tool.frameKey);

  const wrapper = document.createElement('div');
  wrapper.className = 'legacy-tool-frame';
  wrapper.dataset.toolFrame = tool.frameKey;
  wrapper.hidden = true;
  wrapper.innerHTML = '<div class="legacy-tool-first-load"><span></span><small>首次载入管理工具…</small></div>';

  const iframe = document.createElement('iframe');
  iframe.title = tool.title;
  iframe.loading = 'eager';
  iframe.src = iframeSource(tool);
  iframe.setAttribute('allow', 'clipboard-read; clipboard-write');
  iframe.addEventListener('load', () => {
    wrapper.classList.add('is-loaded');
    syncThemeIntoFrame(iframe);
    try {
      iframe.contentDocument?.addEventListener('click', event => {
        const link = event.target.closest?.('a[href]');
        const destination = link && toolFromHref(link.href);
        if (!destination?.native) return;
        event.preventDefault();
        showTool(destination);
      }, true);
    } catch {}
  });

  wrapper.append(iframe);
  ensureHost().append(wrapper);
  const entry = { wrapper, iframe };
  frames.set(tool.frameKey, entry);
  return entry;
}

function setActiveNav(key) {
  document.querySelectorAll('[data-shell-key]').forEach(link => {
    const active = link.dataset.shellKey === key;
    link.classList.toggle('is-active', active);
    if (active) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  });
}

function accountKeyFromUrl(url = new URL(location.href)) {
  const view = url.searchParams.get('view') || 'files';
  if (view !== 'admin') return 'files';
  const section = url.searchParams.get('section') || 'content';
  return section === 'users' ? 'users' : section === 'audit' ? 'audit' : 'content';
}

function accountTitleFromUrl(url = new URL(location.href)) {
  const key = accountKeyFromUrl(url);
  return ({ files: '我的文件', content: '内容管理', audit: '操作记录', users: '成员管理' })[key] || '我的文件';
}

function applyToolChrome(tool) {
  setActiveNav(tool.key);
  setSitePageTitle(tool.title);
}

function restoreAccountChrome(url = new URL(location.href)) {
  setActiveNav(accountKeyFromUrl(url));
  setSitePageTitle(accountTitleFromUrl(url));
}

function buildParentToolUrl(tool) {
  const current = new URL(location.href);
  const url = new URL('/account/', location.origin);
  const view = ['files', 'albums', 'admin'].includes(current.searchParams.get('view')) ? current.searchParams.get('view') : 'files';
  url.searchParams.set('view', view);
  if (view === 'albums' && current.searchParams.get('album')) url.searchParams.set('album', current.searchParams.get('album'));
  if (view === 'admin') {
    const section = ['content', 'users', 'audit'].includes(current.searchParams.get('section')) ? current.searchParams.get('section') : 'content';
    url.searchParams.set('section', section);
  }
  url.searchParams.set('tool', tool.key);
  return url;
}

function showTool(tool, { historyMode = 'push' } = {}) {
  if (!tool) return;
  if (tool.native && activeTool?.key === tool.key && nativeHost && !nativeHost.hidden) return;
  const requestLeave = window.ImgBedStorageSettings?.requestLeave;
  if (activeTool?.native && activeTool.key !== tool.key && requestLeave) {
    const destination = historyMode === 'none' ? new URL(location.href) : null;
    if (!requestLeave(() => {
      if (destination) nativeReplace(history.state, '', destination);
      showTool(tool, { historyMode });
    })) {
      if (destination) nativeReplace(history.state, '', buildParentToolUrl(activeTool));
      return;
    }
  }
  const wasNative = activeTool?.native;
  activeTool = tool;
  if (main) main.hidden = true;
  if (tool.native) {
    if (host) host.hidden = true;
    frames.forEach(frame => { frame.wrapper.hidden = true; });
    const currentNativeHost = ensureNativeHost();
    currentNativeHost.hidden = false;
    window.dispatchEvent(new CustomEvent('imgbed:native-tool-show', { detail: { tool, host: currentNativeHost } }));
  } else {
    if (nativeHost) nativeHost.hidden = true;
    if (wasNative) window.dispatchEvent(new CustomEvent('imgbed:native-tool-hide'));
    const currentHost = ensureHost();
    const entry = ensureFrame(tool);
    frames.forEach(frame => { frame.wrapper.hidden = frame !== entry; });
    currentHost.hidden = false;
  }
  applyToolChrome(tool);
  const url = buildParentToolUrl(tool);
  if (historyMode === 'push') nativePush(history.state, '', url);
  else if (historyMode === 'replace') nativeReplace(history.state, '', url);
}

function hideTool(url, onDiscard) {
  const requestLeave = window.ImgBedStorageSettings?.requestLeave;
  if (activeTool?.native && requestLeave && !requestLeave(() => {
    if (onDiscard) return onDiscard();
    nativeReplace(history.state, '', url);
    hideTool(url);
  })) {
    if (!onDiscard) nativeReplace(history.state, '', buildParentToolUrl(activeTool));
    return false;
  }
  activeTool = null;
  if (host) host.hidden = true;
  if (nativeHost) nativeHost.hidden = true;
  if (main) main.hidden = false;
  window.dispatchEvent(new CustomEvent('imgbed:native-tool-hide'));
  restoreAccountChrome(url);
  return true;
}

const nativeReplace = history.replaceState.bind(history);
const nativePush = history.pushState.bind(history);
history.replaceState = (state, title, value) => {
  if (!activeTool || !value) return nativeReplace(state, title, value);
  try {
    const url = new URL(value, location.href);
    if (/^\/account\/?$/.test(url.pathname)) url.searchParams.set('tool', activeTool.key);
    return nativeReplace(state, title, url);
  } catch {
    return nativeReplace(state, title, value);
  }
};

document.addEventListener('click', event => {
  if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  const link = event.target.closest('a[href]');
  if (!link || link.target === '_blank' || link.hasAttribute('download')) return;

  const tool = toolFromHref(link.href);
  if (tool) {
    event.preventDefault();
    showTool(tool);
    return;
  }

  if (activeTool) {
    const target = accountTargetFromHref(link.href);
    if (target && !hideTool(target, () => link.click())) event.preventDefault();
  }
}, true);

window.addEventListener('popstate', () => {
  const url = new URL(location.href);
  const tool = TOOL_ROUTES[url.searchParams.get('tool')];
  if (tool) showTool(tool, { historyMode: 'none' });
  else if (activeTool) hideTool(url);
});

window.addEventListener('imgbed-theme-change', () => {
  frames.forEach(({ iframe }) => syncThemeIntoFrame(iframe));
});

const shellObserver = new MutationObserver(() => {
  if (!activeTool) return;
  if (main) main.hidden = true;
  applyToolChrome(activeTool);
});
shellObserver.observe(document.body, { childList: true, subtree: true });

if (activeTool) requestAnimationFrame(() => showTool(activeTool, { historyMode: 'replace' }));
