import { getDiscordIdentity } from '../../utils/auth/discordIdentity.js';

const MiB = 1024 * 1024;
const fail = (status, error) => Response.json({ error }, { status, headers: { 'Cache-Control': 'no-store' } });

// One conditional write covers both limits across isolates. Keep just today's
// counters, never file names, URLs or credentials. Failed attempts also count.
async function reserve(db, id, count) {
    const day = new Date().toISOString().slice(0, 10);
    const path = `$."u${id}"`;
    return db.prepare(`INSERT INTO other_data(key,value,type)
        VALUES ('imgbed.catbox.staging',json_set(json_object('day',?,'total',?),?,?),'storage-budget')
        ON CONFLICT(key) DO UPDATE SET value = CASE WHEN json_extract(value,'$.day') < ? THEN excluded.value
            ELSE json_set(value,'$.total',json_extract(value,'$.total') + ?,?,coalesce(json_extract(value,?),0) + ?) END
        WHERE json_extract(value,'$.day') < ? OR (json_extract(value,'$.day') = ?
            AND json_extract(value,'$.total') + ? <= 1000 AND coalesce(json_extract(value,?),0) + ? <= 100)
        RETURNING 1 AS accepted`).bind(day,count,path,count,day,count,path,path,count,day,day,count,path,count).first();
}

// The browser concatenates up to four images with optional previews. RIFF already frames
// each image with its byte length. No filenames or user-controlled destinations.
function splitImages(buffer) {
    const view = new DataView(buffer);
    const fourCC = i => view.getUint32(i);
    const images = [];
    for (let p = 0; p < buffer.byteLength;) {
        if (images.length === 8 || p + 30 > buffer.byteLength || fourCC(p) !== 0x52494646 || fourCC(p+8) !== 0x57454250) return null;
        const size = view.getUint32(p+4,true) + 8;
        const end = p + size;
        if (size < 30 || size > 2 * MiB || end > buffer.byteLength) return null;
        let pixels = false, chunks = 0, edge = 0;
        for (let i = p+12; i < end;) {
            if (++chunks > 5 || i+8 > end || pixels) return null;
            const type = fourCC(i), n = view.getUint32(i+4,true);
            if (!n || i+8+n+(n%2) > end) return null;
            if (type === 0x56503820) { // VP8 lossy key frame
                if (n < 10 || (fourCC(i+10) & 0xffffff) !== 0x9d012a) return null;
                const w = view.getUint16(i+14,true) & 16383, h = view.getUint16(i+16,true) & 16383;
                edge = Math.max(w,h);
                if (!w || !h || edge > 1920) return null;
                pixels = true;
            } else if (type === 0x5650384c) { // VP8L
                if (n < 5 || view.getUint8(i+8) !== 47) return null;
                const bits = view.getUint32(i+9,true);
                edge = Math.max(bits & 16383,(bits >>> 14) & 16383) + 1;
                if (edge > 1920) return null;
                pixels = true;
            } else if (type === 0x56503858) { // VP8X, no animation
                if (i !== p+12 || n !== 10 || (view.getUint8(i+8) & 2)) return null;
            } else if (type !== 0x414c5048 && type !== 0x49434350) return null; // alpha or color profile
            i += 8+n+(n%2);
        }
        if (!pixels) return null;
        images.push({ data:new Uint8Array(buffer,p,size), edge });
        p = end;
    }
    return images.length ? images : null;
}

async function sendImage(image) {
    const form = new FormData();
    form.set('reqtype','fileupload');
    form.set('fileToUpload',new Blob([image],{ type:'image/webp' }),'image.webp');
    const encoded = new Response(form);
    try {
        const res = await fetch('https://catbox.moe/user/api.php', {
            method:'POST', body:await encoded.arrayBuffer(), redirect:'manual', signal:AbortSignal.timeout(14000),
            headers:{ 'Content-Type':encoded.headers.get('Content-Type'), 'User-Agent':'Charatopia-Staging/1.0 (image upload)' },
        });
        if (!res.ok) {
            await res.body?.cancel();
            return { error:`Catbox 拒绝上传（HTTP ${res.status}）`, unavailable:res.status >= 500 };
        }
        let url = '';
        for await (const chunk of res.body) {
            if (chunk.length + url.length > 512) return { error:'Catbox 返回异常' };
            url += new TextDecoder().decode(chunk);
        }
        url = url.trim();
        if (!/^https:\/\/files\.catbox\.moe\/[a-z0-9]+\.webp$/i.test(url)) return { error:'Catbox 未返回有效链接' };
        return { url, thumbnail:`https://wsrv.nl/?url=${url.slice(8)}&w=320&output=webp&q=85`, bytes:image.byteLength };
    } catch {
        return { error:'未收到 Catbox 确认，图片可能已上传', unavailable:true };
    }
}

// Only the public uploader supplies these validated WebP slices. No private
// bucket, original file name or user identifier enters the mirror.
async function mirror(env, image) {
    if (!env.PUBLIC_MEDIA || !env.PUBLIC_MEDIA_ORIGIN) throw Error('Missing public media binding');
    const key = crypto.randomUUID() + '.webp';
    await env.PUBLIC_MEDIA.put(key, image, {
        httpMetadata: { contentType:'image/webp', cacheControl:'public, max-age=86400, immutable' },
    });
    return env.PUBLIC_MEDIA_ORIGIN + '/' + key;
}

async function backupPair(env, main, preview, result) {
    try {
        const original = await mirror(env,main);
        result.sources.push(original);
        // A failed preview must not discard the high-resolution backup.
        result.backupThumbnail = original;
        if (preview) result.backupThumbnail = await mirror(env,preview);
    } catch {
        result.backupFailed = true;
    }
}

// A timeout can mean the primary already exists. Never retry it or invent a
// Catbox URL. Explicit rejections and malformed replies are not outages.
async function sendPair({ main, preview }, publicEnv) {
    const result = await sendImage(main);
    if (result.unavailable && publicEnv) {
        const copy = { primaryFailed:true, sources:[], bytes:main.byteLength };
        await backupPair(publicEnv,main,preview,copy);
        if (!copy.sources.length) return { error:result.error + '，R2 也未保存' };
        return { ...copy, url:copy.sources[0], thumbnail:copy.backupThumbnail };
    }
    if (!result.url) return result;
    result.sources = [result.url];
    const [backup] = await Promise.all([
        preview ? sendImage(preview) : result,
        publicEnv && backupPair(publicEnv,main,preview,result),
    ]);
    if (!backup.url) result.previewFailed = true;
    result.fallback = backup.url || result.url;
    result.thumbnail += '&default=' + encodeURIComponent(result.fallback);
    return result;
}

export async function onRequestPost({ request, env }) {
    if (env.IMGBED_RUNTIME_SCOPE !== 'staging') return fail(404,'未开放');
    if (request.headers.get('Origin') !== new URL(request.url).origin) return fail(403,'请从本站上传');
    if (!env.img_d1?.prepare) return fail(503,'暂时无法核对额度');
    const identity = await getDiscordIdentity(env,request);
    if (!identity) return fail(401,'请重新登录');
    const length = Number(request.headers.get('Content-Length'));
    if (!Number.isSafeInteger(length) || length <= 0 || length > 6 * MiB) return fail(413,'请减小批次大小');
    if (request.headers.get('Content-Type') !== 'application/octet-stream') return fail(415,'仅接受 WebP 批次');
    const buffer = await request.arrayBuffer();
    const images = length === buffer.byteLength && splitImages(buffer);
    if (!images) return fail(400,'请使用本机压缩后的静态 WebP');
    // Each digit counts the WebP frames for one source (main, then optional backup).
    const layout = request.headers.get('X-Catbox-Frames') ?? '1'.repeat(images.length);
    if (!/^[12]{1,4}$/.test(layout)) return fail(400,'批次格式错误');
    const pairs = [];
    for (const count of layout) {
        const main = images.shift();
        const preview = count === '2' ? images.shift() : null;
        if (!main || (count === '2' && (!preview || preview.edge > 320 || preview.data.length > 256*1024))) return fail(400,'缩略图格式错误');
        pairs.push({ main:main.data, preview:preview?.data });
    }
    if (images.length) return fail(400,'批次格式错误');
    try {
        if (!await reserve(env.img_d1,identity.id,pairs.length)) return fail(429,'个人或全站今日剩余额度不足，请在 UTC 零点后再试');
    } catch {
        return fail(503,'暂时无法核对额度，已暂停上传');
    }
    // Older tabs only disclosed Catbox uploads, so they stay Catbox-only.
    const publicEnv = request.headers.get('X-Catbox-Backup') === 'r2' ? env : null;
    const results = [];
    for (let i = 0; i < pairs.length; i += 2) {
        results.push(...await Promise.all(pairs.slice(i,i+2).map(pair => sendPair(pair,publicEnv))));
    }
    return Response.json({ results },{ headers:{ 'Cache-Control':'no-store' } });
}
