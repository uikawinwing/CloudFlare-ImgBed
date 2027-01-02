const MiB = 1024 * 1024;

// Check dimensions and animation flags before allocating a full decoded bitmap.
function dimensions(view) {
  const u32 = i => view.getUint32(i);
  if (u32(0) === 0x89504e47 && u32(4) === 0x0d0a1a0a) {
    for (let i = 8; i + 8 <= view.byteLength; i += 12 + u32(i)) {
      if (u32(i+4) === 0x6163544c) throw Error('不支持动画 PNG');
      if (u32(i+4) === 0x49444154) return [u32(16),u32(20)];
    }
  }
  if (u32(0) === 0x52494646 && u32(8) === 0x57454250) {
    if (u32(12) === 0x56503858) {
      if (view.getUint8(20) & 2) throw Error('不支持动画 WebP');
      return [(view.getUint32(23,true) >>> 8)+1,(view.getUint32(26,true) >>> 8)+1];
    }
    if (u32(12) === 0x56503820) return [view.getUint16(26,true)&16383,view.getUint16(28,true)&16383];
    if (u32(12) === 0x5650384c) {
      const bits = view.getUint32(21,true);
      return [(bits&16383)+1,((bits>>>14)&16383)+1];
    }
  }
  if (view.getUint16(0) === 0xffd8) {
    for (let i = 2; i+9 <= view.byteLength && view.getUint8(i) === 255;) {
      const tag = view.getUint8(i+1);
      if (tag === 255) { i++; continue; }
      if ([192,193,194].includes(tag)) return [view.getUint16(i+7),view.getUint16(i+5)];
      if (tag === 218) break;
      i += 2 + view.getUint16(i+2);
    }
  }
  throw Error('仅支持静态 PNG、JPEG 和 WebP');
}

async function compress(file) {
  if (file.size > 20*MiB) throw Error('原图超过 20 MiB');
  if (file.size < 30) throw Error('文件不完整');
  const [w,h] = dimensions(new DataView(await file.arrayBuffer()));
  if (!w || !h || w*h > 32000000 || Math.max(w,h) > 16384) throw Error('图片尺寸过大或无效');
  const bitmap = await createImageBitmap(file);
  const canvas = document.createElement('canvas');
  try {
    const scale = Math.min(1,1920/Math.max(bitmap.width,bitmap.height));
    canvas.width = Math.max(1,Math.round(bitmap.width*scale));
    canvas.height = Math.max(1,Math.round(bitmap.height*scale));
    const ctx = canvas.getContext('2d');
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(bitmap,0,0,canvas.width,canvas.height);
    const blob = await new Promise(resolve => canvas.toBlob(resolve,'image/webp',0.9));
    if (blob?.type !== 'image/webp') throw Error('浏览器无法编码 WebP');
    if (blob.size > 2*MiB) throw Error('压缩后超过 2 MiB，请先缩小原图');
    const edge = Math.max(canvas.width,canvas.height);
    if (edge <= 320) return [blob];
    canvas.width = Math.max(1,Math.round(bitmap.width*320/Math.max(bitmap.width,bitmap.height)));
    canvas.height = Math.max(1,Math.round(bitmap.height*320/Math.max(bitmap.width,bitmap.height)));
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(bitmap,0,0,canvas.width,canvas.height);
    const preview = await new Promise(resolve => canvas.toBlob(resolve,'image/webp',0.85));
    if (preview?.type !== 'image/webp' || preview.size > 256*1024) throw Error('无法生成备用缩略图');
    return [blob,preview];
  } finally {
    bitmap.close();
    canvas.width = canvas.height = 0;
  }
}

export function validResult(item) {
  const catbox = /^https:\/\/files\.catbox\.moe\/[a-z0-9]+\.webp$/i;
  const cdn = /^https:\/\/cdn(?:-staging)?\.uika\.cc\.cd\/[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.webp$/;
  if (item?.primaryFailed === true) {
    return typeof item.url === 'string' && cdn.test(item.url) &&
      Array.isArray(item.sources) && item.sources.length === 1 && item.sources[0] === item.url &&
      typeof item.thumbnail === 'string' && cdn.test(item.thumbnail) && item.thumbnail === item.backupThumbnail;
  }
  if (item?.sources !== undefined) {
    const sources = item.sources;
    if (!Array.isArray(sources) || sources[0] !== item.url || sources.length > 2) return false;
    if (sources.length === 2 && (typeof sources[1] !== 'string' || !cdn.test(sources[1]))) return false;
  }
  if (item?.backupThumbnail !== undefined && (!item.sources?.[1] ||
      typeof item.backupThumbnail !== 'string' || !cdn.test(item.backupThumbnail))) return false;
  if (item?.fallback && !catbox.test(item.fallback)) return false;
  const suffix = item?.fallback ? '&default=' + encodeURIComponent(item.fallback) : '';
  return typeof item?.url === 'string' && catbox.test(item.url)
    && item.thumbnail === `https://wsrv.nl/?url=${item.url.slice(8)}&w=320&output=webp&q=85` + suffix;
}

// Also handles old session records which predate the sources array.
export function linkRecord({name,url,thumbnail,fallback,previewFailed,bytes,sources,backupThumbnail,backupFailed,primaryFailed}) {
  const title = String(name || '').replace(/\.(?:png|jpe?g|webp)$/i,'');
  return {name,title,url,sources:sources || [url],thumbnail,backupThumbnail,fallback,previewFailed,backupFailed,bytes,primaryFailed};
}

export async function uploadCatbox(items, signal, update) {
  let batch = [], size = 0, stopped = false;
  async function flush() {
    if (!batch.length || signal.aborted) return;
    batch.forEach(({item}) => update(item,'上传中'));
    try {
      const response = await fetch('/api/user/catbox', {
        method:'POST', headers:{'X-Catbox-Frames':batch.map(entry => entry.frames.length).join(''),'X-Catbox-Backup':'r2'},
        body:new Blob(batch.flatMap(entry => entry.frames),{type:'application/octet-stream'}),
        redirect:'error', signal:AbortSignal.timeout(65000),
      });
      const data = await response.json();
      if (!response.ok || data.results?.length !== batch.length) {
        stopped = true;
        batch.forEach(({item}) => update(item,data.error || '未确认上传结果',true));
      } else {
        stopped = !data.results.some(validResult);
        batch.forEach(({item},i) => {
          const result = data.results[i];
          if (validResult(result)) {
            Object.assign(item,linkRecord({...result,name:item.name}));
            update(item,'已上传');
          } else update(item,result?.error || '未收到有效链接',true);
        });
      }
    } catch {
      stopped = true;
      batch.forEach(({item}) => update(item,'连接中断，可能已上传',true));
    }
    batch = [];
    size = 0;
  }
  for (const item of items) {
    if (signal.aborted || stopped) break;
    update(item,'本机压缩中');
    let frames;
    try { frames = await compress(item.file); }
    catch (error) {
      update(item,error.constructor === Error ? error.message : '图片解码失败',true);
      continue;
    }
    const bytes = frames.reduce((sum,frame) => sum + frame.size,0);
    if (size + bytes > 6*MiB) await flush();
    if (signal.aborted || stopped) break;
    batch.push({item,frames});
    size += bytes;
    update(item,'等待上传');
    if (batch.length === 4) await flush();
  }
  if (!stopped) await flush();
  items.filter(item => !item.url && !item.failed).forEach(item => update(item,'未上传',true));
}
