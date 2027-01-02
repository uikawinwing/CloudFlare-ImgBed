// These are local reservations, not Cloudflare invoices. Even 32 UTC days
// across both deployments leave headroom for other users of the account.
const limits = {
    production: { reads: 160000, writes: 16000, bytes: 4000000000, transforms: 1800, thumbnails: 1800 },
    staging: { reads: 20000, writes: 2000, bytes: 600000000, transforms: 200, thumbnails: 198 },
};
const monthly = kind => kind === 'transforms' || kind === 'thumbnails';
const prefix = 'imgbed.budget.v1:';
const budget = Symbol('storageBudget');
const sizedPut = Symbol('sizedPut');
const readBlocks = new WeakMap();

export class BudgetError extends Error {
    constructor(reason) {
        super(`Storage protection: ${reason}`);
        this.statusCode = 503;
    }
}

// Keep the byte high-water mark across days. Never refund on an ambiguous
// failure, overwrite or delete. Only an operator can reconcile physical usage.
const reserveSql = `INSERT INTO other_data (key, value, type)
    VALUES (?1, json_object('period', ?2, 'count', ?3, 'bytes', ?4), 'storage-budget')
    ON CONFLICT(key) DO UPDATE SET value = json_object(
        'period', ?2,
        'count', ?3 + CASE WHEN json_extract(value,'$.period') = ?2 THEN json_extract(value,'$.count') ELSE 0 END,
        'bytes', json_extract(value,'$.bytes') + ?4)
    WHERE json_extract(value,'$.period') <= ?2
      AND json_extract(value,'$.count') >= 0 AND json_extract(value,'$.bytes') >= 0
      AND (json_extract(value,'$.period') < ?2 OR json_extract(value,'$.count') + ?3 <= ?5)
      AND json_extract(value,'$.bytes') + ?4 <= ?6
    RETURNING value`;

async function reserve(state, kind, bytes = 0) {
    const { db, scope } = state;
    const cap = limits[scope];
    if (!Number.isSafeInteger(bytes) || bytes < 0 || bytes > cap.bytes) throw new BudgetError('invalid or excessive size');
    const period = new Date().toISOString().slice(0, monthly(kind) ? 7 : 10);
    // Prepay small blocks to avoid a D1 write on every cache miss. Unused
    // slots expire with this isolate or UTC day and are never reissued.
    const count = kind === 'reads' ? 32 : 1;
    const block = kind === 'reads' && readBlocks.get(db);
    if (block && block.scope === scope && block.period === period && block.left > 0) {
        block.left--;
        return;
    }
    let row;
    try {
        row = await db.prepare(reserveSql).bind(prefix + scope + ':' + kind, period, count, bytes, cap[kind], cap.bytes).first();
    } catch {
        throw new BudgetError('quota database unavailable');
    }
    if (!row) throw new BudgetError(`${kind} allowance exhausted`);
    const used = JSON.parse(row.value);
    if (used.count - count < cap[kind] * 0.8 && used.count >= cap[kind] * 0.8) console.warn('Storage budget reached 80%', scope, kind);
    if (used.bytes - bytes < cap.bytes * 0.8 && used.bytes >= cap.bytes * 0.8) console.warn('Storage budget reached 80%', scope, 'bytes');
    if (kind === 'reads') readBlocks.set(db, { scope, period, left: count - 1 });
}

function bodySize(body) {
    if (body instanceof Blob) return body.size;
    if (body instanceof ArrayBuffer || ArrayBuffer.isView(body)) return body.byteLength;
    return NaN;
}

// Streams have no reliable .size. Use only the server's FixedLengthStream
// length or an R2 object's own size, never an incoming Content-Length header.
export function putSizedStream(bucket, key, stream, size, options) {
    return bucket[sizedPut] ? bucket[sizedPut](key, stream, size, options) : bucket.put(key, stream, options);
}

function protectBucket(bucket, state) {
    function multipart(upload) {
        return {
            key: upload.key, uploadId: upload.uploadId,
            async uploadPart(number, body, ...options) {
                await reserve(state, 'writes', bodySize(body));
                return upload.uploadPart(number, body, ...options);
            },
            async complete(parts) {
                await reserve(state, 'writes');
                return upload.complete(parts);
            },
            abort: () => upload.abort(),
        };
    }
    // Expose only operations the app actually uses. Cleanup stays available.
    return {
        async get(...args) { await reserve(state, 'reads'); return bucket.get(...args); },
        async head(...args) { await reserve(state, 'reads'); return bucket.head(...args); },
        async put(key, body, options) {
            await reserve(state, 'writes', bodySize(body));
            return bucket.put(key, body, options);
        },
        async [sizedPut](key, stream, size, options) {
            await reserve(state, 'writes', size);
            return bucket.put(key, stream, options);
        },
        delete: (...args) => bucket.delete(...args),
        async createMultipartUpload(...args) {
            await reserve(state, 'writes');
            return multipart(await bucket.createMultipartUpload(...args));
        },
        resumeMultipartUpload: (...args) => multipart(bucket.resumeMultipartUpload(...args)),
    };
}

export function protectStorage(env, scope = 'production') {
    const state = { db: env.img_d1, scope };
    const guarded = { ...env, [budget]: state };
    for (const name of ['img_r2', 'THUMBNAILS', 'CHARINFO_UPLOAD_STAGING', 'PUBLIC_MEDIA']) {
        if (env[name]) guarded[name] = protectBucket(env[name], state);
    }
    return guarded;
}

export async function reserveTransform(env, permanent = false) {
    if (env[budget]) await reserve(env[budget], permanent ? 'thumbnails' : 'transforms');
}

export async function storageBudgetStatus(env) {
    const state = env[budget];
    if (!state?.db) return null;
    const { db, scope } = state;
    const keys = ['reads', 'writes', 'transforms', 'thumbnails'].map(kind => prefix + scope + ':' + kind);
    const { results } = await db.prepare('SELECT key, value FROM other_data WHERE key IN (?, ?, ?, ?)').bind(...keys).all();
    const now = new Date().toISOString();
    const reserved = { reads: 0, writes: 0, transforms: 0, thumbnails: 0, bytes: 0 };
    for (const row of results) {
        const kind = row.key.split(':').pop();
        const usage = JSON.parse(row.value);
        if (kind === 'writes') reserved.bytes = usage.bytes;
        if (usage.period === now.slice(0, monthly(kind) ? 7 : 10)) reserved[kind] = usage.count;
    }
    return { scope, reserved, limits: limits[scope] };
}
