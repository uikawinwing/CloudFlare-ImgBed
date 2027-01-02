import { uploadCatbox, validResult, linkRecord } from './catbox-client.js';

let dialog;
export function openCatbox(userId) {
  if (dialog) return dialog.showModal();
  const key = `catbox-links:${userId}`;
  let items = [], controller;
  try {
    items = JSON.parse(sessionStorage.getItem(key) || '[]').filter(validResult);
  } catch { /* Private browsing may disable tab storage. */ }
  dialog = document.createElement('dialog');
  dialog.className = 'catbox-dialog';
  dialog.setAttribute('aria-labelledby','catbox-title');
  dialog.innerHTML = `<header><h2 id="catbox-title">Catbox 批量外链</h2><button type="button" class="button" data-close>关闭</button></header>
    <p>本机转成 WebP（质量 90%，长边最多 1920 像素），大图另生成 320 像素的缩略图。上传后选「复制给 CharInfo」可保留主备链接。</p>
    <p class="catbox-warning">图片和缩略图将匿名上传到 Catbox，并在本站 R2 公开备份。Catbox 超时或服务故障时只返回 R2 链接。任何拿到链接的人都能查看。请勿上传私密图片。本站无法撤回 Catbox 图片，上传结果不会加入「我的文件」。</p>
    <div class="catbox-pick"><input hidden type="file" multiple accept="image/png,image/jpeg,image/webp">
      <button class="button" data-pick>选择图片</button><span>或拖到这里 · 静态 PNG、JPEG、WebP<br>每次最多 40 张，单张 20 MiB，每人每天 100 张（UTC）</span></div>
    <div class="catbox-actions"><button class="button primary" data-start>上传到 Catbox</button><button class="button" data-stop>停止后续上传</button>
      <button class="button" data-copy="url">复制全部直链</button><button class="button" data-copy="thumbnail">复制缩略图链接</button>
      <button class="button primary" data-charinfo>复制给 CharInfo</button><button class="button" data-save>导出 JSON</button><button class="button" data-clear>清空列表</button></div>
    <p role="status"></p><ol></ol><small>链接仅保留在当前标签页，关闭前请复制或导出。清空列表不会删除 Catbox 图片或 R2 备份。</small>`;
  document.body.append(dialog);
  const find = selector => dialog.querySelector(selector);
  const status = find('[role=status]');
  const input = find('input');
  const results = () => items.filter(validResult).map(linkRecord);
  function refresh() {
    const done = results();
    const pending = items.filter(item => !item.url);
    find('[data-close]').disabled = !!controller;
    find('[data-pick]').disabled = !!controller || pending.length > 0;
    find('[data-stop]').hidden = !controller;
    dialog.querySelectorAll('[data-remove]').forEach(button => button.hidden = !!controller);
    find('[data-start]').hidden = !!controller || !pending.length;
    find('[data-start]').textContent = pending.some(item => item.failed) ? `重试未成功的 ${pending.length} 张` : `上传 ${pending.length} 张到 Catbox`;
    find('[data-clear]').hidden = !!controller || !items.length;
    dialog.querySelectorAll('[data-copy],[data-save],[data-charinfo]').forEach(button => button.hidden = !done.length);
    status.textContent = items.length ? `已获取 ${done.length} / ${items.length} 个链接${controller ? ' · 处理中' : pending.some(item => item.failed) ? ' · 重试可能产生重复上传' : ''}` : '';
    try { sessionStorage.setItem(key,JSON.stringify(done)); }
    catch { status.textContent += ' 当前浏览器无法暂存链接，请及时复制。'; }
  }
  function update(item,text,failed = false) {
    item.failed = failed;
    item.row.querySelector('small').textContent = text;
    item.row.classList.toggle('failed',failed);
    if (validResult(item)) {
      const preview = document.createElement('img');
      preview.alt = '';
      preview.loading = 'lazy';
      preview.referrerPolicy = 'no-referrer';
      preview.onerror = () => { preview.onerror = null; preview.src = item.backupThumbnail || item.fallback || item.url; };
      preview.src = item.thumbnail;
      const link = document.createElement('a');
      link.href = link.textContent = item.url;
      link.target = '_blank';
      link.rel = 'noreferrer';
      item.row.querySelector('div').append(link);
      const backup = item.primaryFailed
        ? '仅 R2 · Catbox 未确认，请勿重复上传' + (item.backupFailed ? ' · 小图未保存' : '')
        : !item.sources?.[1] ? '无 R2 备份' : item.backupFailed ? 'R2 仅备份了大图' : 'R2 已备份';
      item.row.querySelector('small').textContent = `${Math.ceil(item.bytes/1024)} KiB · ${backup}${item.previewFailed ? ' · Catbox 小图上传失败' : ''}`;
      const copy = document.createElement('button');
      copy.className = 'button';
      copy.textContent = '复制直链';
      copy.onclick = () => copyLinks([item.url]);
      item.row.querySelector('[data-remove]')?.remove();
      item.row.prepend(preview);
      item.row.append(copy);
      delete item.file;
      refresh();
    }
  }
  function addRow(item) {
    const row = item.row = document.createElement('li');
    row.innerHTML = '<div><strong></strong><small></small></div>';
    row.querySelector('strong').textContent = item.name;
    find('ol').append(row);
    if (!item.url) {
      const remove = document.createElement('button');
      remove.className = 'button';
      remove.dataset.remove = '';
      remove.textContent = '移除';
      remove.onclick = () => {
        items = items.filter(entry => entry !== item);
        row.remove();
        refresh();
      };
      row.append(remove);
    }
    update(item,'待上传');
  }
  function choose(files) {
    if (controller || !files.length) return;
    if (items.some(item => !item.url)) { status.textContent = '请先上传或移除待处理图片。'; return; }
    if (files.length > 40) { status.textContent = '请每次选择不超过 40 张。'; return; }
    for (const file of files) {
      const item = {name:file.name,file};
      items.push(item);
      addRow(item);
    }
    refresh();
  }
  async function copyLinks(links, message) {
    try {
      await navigator.clipboard.writeText(links.join('\n'));
      status.textContent = message || `已复制 ${links.length} 个链接`;
    } catch { status.textContent = '无法访问剪贴板，请导出 JSON 保存链接。'; }
  }
  dialog.oncancel = event => {
    if (controller) {
      event.preventDefault();
      status.textContent = '上传中，请先停止后续上传并等待当前请求完成。';
    }
  };
  find('[data-close]').onclick = () => dialog.close();
  find('[data-pick]').onclick = () => input.click();
  input.onchange = () => { choose([...input.files]); input.value = ''; };
  for (const type of ['dragenter','dragover','dragleave','drop','paste']) dialog.addEventListener(type,event => {
    event.stopPropagation();
    if (type !== 'paste') event.preventDefault();
    if (type === 'drop') choose([...event.dataTransfer.files]);
    if (type === 'paste') choose([...event.clipboardData.files]);
  });
  find('[data-start]').onclick = async () => {
    if (controller) return;
    const pending = items.filter(item => !item.url);
    controller = new AbortController();
    pending.forEach(item => update(item,'等待压缩'));
    refresh();
    try { await uploadCatbox(pending,controller.signal,update); }
    finally { controller = null; refresh(); }
  };
  find('[data-stop]').onclick = () => { controller?.abort(); status.textContent = '正在等待已发出的请求完成…'; };
  find('[data-clear]').onclick = () => { items = []; find('ol').replaceChildren(); refresh(); };
  find('[data-charinfo]').onclick = () => {
    const done = results();
    return copyLinks([JSON.stringify(done)],`已复制 ${done.length} 张图片的 CharInfo 资料`);
  };
  dialog.querySelectorAll('[data-copy]').forEach(button => button.onclick = () => copyLinks(results().map(item => item[button.dataset.copy])));
  find('[data-save]').onclick = () => {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([JSON.stringify(results(),null,2)],{type:'application/json'}));
    a.download = 'catbox-links.json';
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href),1000);
  };
  window.addEventListener('beforeunload',event => {
    if (controller) { event.preventDefault(); event.returnValue = ''; }
  });
  items.forEach(addRow);
  refresh();
  dialog.showModal();
}
