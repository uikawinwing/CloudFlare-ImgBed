import assert from 'node:assert/strict';
import { TestD1 } from './helpers/d1.js';
import { onRequest as serveThumbnail } from '../functions/thumb/[[path]].js';
import { protectStorage, putSizedStream, reserveTransform, storageBudgetStatus, BudgetError } from '../functions/utils/storageBudget.js';

function fixture() {
    const db = new TestD1();
    db.exec('CREATE TABLE other_data (key TEXT PRIMARY KEY, value TEXT NOT NULL, type TEXT)');
    const calls = [];
    const multipart = { uploadId: 'test', key: 'file', uploadPart: () => calls.push('part'), complete: () => calls.push('complete'), abort: () => calls.push('abort') };
    const bucket = { get: () => calls.push('get'), head: () => calls.push('head'), put: () => calls.push('put'), delete: () => calls.push('delete'),
        createMultipartUpload: () => multipart, resumeMultipartUpload: () => multipart };
    const raw = { img_d1: db, THUMBNAILS: bucket, img_r2: bucket, CHARINFO_UPLOAD_STAGING: bucket, PUBLIC_MEDIA: bucket };
    const env = protectStorage(raw, 'staging');
    function seed(kind, count, bytes = 0, period = new Date().toISOString().slice(0, kind === 'transforms' ? 7 : 10)) {
        db.db.prepare('INSERT OR REPLACE INTO other_data(key,value) VALUES (?,?)').run('imgbed.budget.v1:staging:' + kind, JSON.stringify({ period, count, bytes }));
    }
    return { raw, env, seed, calls };
}

describe('Worker storage cost guard', () => {
    it('directs a portrait to the existing 720px WebP without fetching the original after exhaustion', async () => {
        const metadata = { FileType: 'image/png', TimeStamp: 123, Thumbnail: { Version: 2, Channel: 'CloudflareR2',
            CreatedAt: 456, Variants: Object.fromEntries(['avatar','library','gallery'].map(name => [name, { Key: name }])) } };
        const env = protectStorage({ img_url: { get: async () => null, getWithMetadata: async () => ({ metadata }) },
            IMAGES: { input() { assert.fail('conversion must not run'); } } });
        const response = await serveThumbnail({ env, params: { path: 'a.png' },
            request: new Request('https://example.test/thumb/a.png?variant=portrait&v=456') });
        assert.equal(response.status, 302);
        assert.equal(response.headers.get('location'), 'https://example.test/thumb/a.png?v=456');
        assert.equal(response.headers.get('cache-control'), 'no-store');
    });
    it('shares write capacity across permanent, temporary and multipart writes, even across requests', async () => {
        const { env, raw, seed, calls } = fixture();
        seed('writes', 1999);
        const jobs = await Promise.allSettled([env.THUMBNAILS.put('x', new Blob(['abc'])),
            protectStorage(raw, 'staging').img_r2.put('z', new Uint8Array(3))]);
        assert.equal(jobs.filter(x => x.status === 'fulfilled').length, 1);
        await assert.rejects(putSizedStream(env.CHARINFO_UPLOAD_STAGING, 's', null, 4), BudgetError);
        await assert.rejects(env.PUBLIC_MEDIA.put('public.webp', new Uint8Array(4)), BudgetError);
        await assert.rejects(env.img_r2.createMultipartUpload('x'), BudgetError);
        const upload = env.img_r2.resumeMultipartUpload('x', 'test');
        await assert.rejects(upload.uploadPart(1, new ArrayBuffer(10)), BudgetError);
        await assert.rejects(upload.complete([]), BudgetError);
        await upload.abort();
        await env.img_r2.delete('x');
        assert.deepEqual(calls, ['put', 'abort', 'delete']);
        assert.equal((await storageBudgetStatus(env)).reserved.bytes, 3);
    });
    it('does not reset bytes at midnight, rejects unknown sizes, allows exactly the remaining bytes', async () => {
        const { env, seed, calls } = fixture();
        seed('writes', 2000, 599999990, '2001-01-01');
        const upload = await env.img_r2.createMultipartUpload('x');
        await upload.uploadPart(1, new ArrayBuffer(6));
        await upload.complete([]);
        await putSizedStream(env.CHARINFO_UPLOAD_STAGING, 'a', null, 4);
        await assert.rejects(env.THUMBNAILS.put('x', new Blob(['a'])), BudgetError);
        await assert.rejects(env.img_r2.put('x', {}), BudgetError);
        await assert.rejects(putSizedStream(env.img_r2, 'a', null, -1), BudgetError);
        assert.deepEqual(calls, ['part', 'complete', 'put']);
        assert.equal((await storageBudgetStatus(env)).reserved.bytes, 600000000);
    });
    it('precharges reads once per block, stops before the next bucket operation and isolates environments', async () => {
        const { env, raw, seed, calls } = fixture();
        seed('reads', 19968);
        for (let i = 0; i < 32; i++) await env.THUMBNAILS.get('x');
        await assert.rejects(env.CHARINFO_UPLOAD_STAGING.head('x'), BudgetError);
        assert.equal(calls.length, 32);
        await protectStorage(raw).img_r2.head('x');
        assert.equal(calls.length, 33);
    });
    it('fails closed on unavailable accounting and preserves cleanup', async () => {
        const { raw, calls } = fixture();
        const env = protectStorage({ ...raw, img_d1: null });
        await assert.rejects(env.img_r2.get('a'), BudgetError);
        await assert.rejects(env.THUMBNAILS.put('x', new Blob(['data'])), BudgetError);
        await assert.rejects(reserveTransform(env), BudgetError);
        await env.THUMBNAILS.delete('x');
        assert.deepEqual(calls, ['delete']);
    });
    it('counts attempted writes on timeout and resets only the expired transform month', async () => {
        const { raw, env, seed } = fixture();
        raw.img_r2.put = () => { throw new Error('timeout'); };
        await assert.rejects(env.img_r2.put('x', new Blob(['data'])), /timeout/);
        seed('transforms', 200);
        await assert.rejects(reserveTransform(env), BudgetError);
        await reserveTransform(env, true);
        seed('transforms', 400, 0, '2001-01');
        await reserveTransform(env);
        assert.deepEqual((await storageBudgetStatus(env)).reserved, { reads: 0, writes: 1, bytes: 4, transforms: 1, thumbnails: 1 });
    });
});
