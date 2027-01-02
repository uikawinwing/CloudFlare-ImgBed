import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { TestD1 } from './helpers/d1.js';
import { onRequestPost } from '../functions/api/user/catbox.js';
import { validResult, linkRecord } from '../frontend-dist/account/catbox-client.js';

const origin = 'https://example.test';
const image = Buffer.from('UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA','base64');
const link = 'https://files.catbox.moe/abc123.webp';
const cdn = 'https://cdn-staging.uika.cc.cd';
const backup = { 'X-Catbox-Backup':'r2' };

describe('staging Catbox batches', () => {
    let db, env, calls, writes;
    const original = globalThis.fetch;
    beforeEach(() => {
        db = new TestD1();
        db.exec(readFileSync(new URL('../database/init.sql', import.meta.url), 'utf8'));
        db.exec(`INSERT INTO users (discord_id, username, created_at, updated_at) VALUES ('1','A',1,1)`);
        env = { IMGBED_RUNTIME_SCOPE:'staging', img_d1:db, img_url:{get:async key => key === 'manage@session@test' ? JSON.stringify({
            authType:'user',expiresAt:Date.now()+60000,identity:{id:'1'},
        }) : null} };
        calls = [];
        writes = [];
        env.PUBLIC_MEDIA_ORIGIN = cdn;
        env.PUBLIC_MEDIA = { put: async (key, data, options) => writes.push({key,data,options}) };
        globalThis.fetch = async (url, init) => {
            calls.push(new Request(url,init));
            return new Response(calls.length === 1 ? link : 'https://example.test/untrusted.webp');
        };
    });
    afterEach(() => { globalThis.fetch = original; db.db.close(); });
    function post(body = image, headers = {}) {
        return onRequestPost({env,request:new Request(origin+'/api/user/catbox',{ method:'POST',body,
            headers:{ Origin:origin,Cookie:'user_session=test','Content-Type':'application/octet-stream','Content-Length':String(body.length),...headers } })});
    }
    it('forwards only WebP, returning direct links in order without trusting arbitrary upstream URLs', async () => {
        const {results} = await (await post(Buffer.concat([image,image]))).json();
        assert.equal(calls.length,2);
        assert.ok(validResult(results[0]));
        assert.ok(results[1].error);
        assert.equal(calls[0].url,'https://catbox.moe/user/api.php');
        assert.equal(calls[0].headers.has('Cookie'),false);
        const form = await calls[0].formData();
        assert.deepEqual([...form.keys()],['reqtype','fileToUpload']);
        assert.equal(form.get('reqtype'),'fileupload');
        assert.deepEqual(Buffer.from(await form.get('fileToUpload').arrayBuffer()),image);
        assert.equal(db.db.prepare('SELECT COUNT(*) AS n FROM files').get().n,0);
        assert.equal(writes.length,0);
    });
    it('keeps a usable R2-only export during a Catbox outage without retrying or republishing old clients', async () => {
        let attempts = 0;
        globalThis.fetch = async () => { attempts++; throw Error('timeout'); };
        const [old] = (await (await post()).json()).results;
        assert.ok(old.error);
        assert.equal(writes.length,0);
        const [saved] = (await (await post(Buffer.concat([image,image]),{...backup,'X-Catbox-Frames':'2'})).json()).results;
        assert.equal(attempts,2);
        assert.equal(writes.length,2);
        assert.equal(saved.primaryFailed,true);
        assert.deepEqual(saved.sources,[cdn+'/'+writes[0].key]);
        assert.equal(saved.thumbnail,cdn+'/'+writes[1].key);
        assert.ok(validResult(linkRecord(saved)));
        assert.ok(!validResult({...saved,url:link,sources:[link]}));
        env.PUBLIC_MEDIA.put = async () => { throw Error('quota'); };
        const [failed] = (await (await post(image,backup)).json()).results;
        assert.ok(failed.error && !failed.url);
    });
    it('mirrors confirmed public files, keeping thumbnails and both original links in exports',async () => {
        const preview = Buffer.from(image);
        preview.writeUInt16LE(2,26);
        const body = Buffer.concat([image,preview]);
        const [result] = (await (await post(body,{ ...backup,'X-Catbox-Frames':'2' })).json()).results;
        assert.equal(writes.length,2);
        assert.deepEqual(Buffer.from(writes[0].data),image);
        assert.deepEqual(Buffer.from(writes[1].data),preview);
        for (const {options} of writes) {
            assert.equal(options.httpMetadata.contentType,'image/webp');
            assert.match(options.httpMetadata.cacheControl,/public/);
        }
        assert.notEqual(writes[0].key,writes[1].key);
        assert.deepEqual(result.sources,[link,cdn+'/'+writes[0].key]);
        assert.equal(result.backupThumbnail,cdn+'/'+writes[1].key);
        assert.ok(validResult(result));
        assert.equal(result.previewFailed,true);
        const record = linkRecord({ ...result,name:'开心.PNG',file:{},row:{} });
        assert.equal(record.title,'开心');
        assert.deepEqual(record.sources,result.sources);
        assert.equal(record.backupThumbnail,result.backupThumbnail);
        assert.ok(!('file' in record || 'row' in record));
        assert.ok(!validResult({ ...record,sources:[link,'https://other.test/unsafe.webp'] }));
        assert.ok(!validResult({ ...record,backupThumbnail:'https://other.test/unsafe.webp' }));
        assert.ok(!validResult({ ...record,sources:[link] }));
    });
    it('reuses one small backup and never publishes rejected Catbox uploads',async () => {
        const [ok,rejected] = (await (await post(Buffer.concat([image,image]),backup)).json()).results;
        assert.ok(rejected.error);
        assert.equal(writes.length,1);
        assert.equal(ok.backupThumbnail,ok.sources[1]);
        assert.ok(validResult(ok));
    });
    it('retains confirmed links when the R2 write or preview fails, with no primary retry',async () => {
        env.PUBLIC_MEDIA.put = async () => { throw Error('quota'); };
        const [failed] = (await (await post(image,backup)).json()).results;
        assert.deepEqual(failed.sources,[link]);
        assert.ok(failed.backupFailed && validResult(failed));
        assert.equal(calls.length,1);
        calls.length = 0;
        env.PUBLIC_MEDIA.put = async key => {
            if (writes.length) throw Error('preview quota');
            writes.push(key);
        };
        const [partial] = (await (await post(Buffer.concat([image,image]),{...backup,'X-Catbox-Frames':'2'})).json()).results;
        assert.deepEqual(partial.sources,[link,cdn+'/'+writes[0]]);
        assert.equal(partial.backupThumbnail,partial.sources[1]);
        assert.ok(partial.backupFailed && validResult(partial));
        assert.equal(calls.length,2);
    });
    it('pairs backup thumbnails with their original and keeps the main URL on partial failure', async () => {
        const headers = { 'X-Catbox-Frames':'2' };
        assert.equal((await post(image,headers)).status,400);
        const body = Buffer.concat([image,image]);
        const failed = (await (await post(body,headers)).json()).results[0];
        assert.ok(failed.previewFailed && validResult(failed));
        assert.equal(failed.url,link);
        let n = 0;
        const small = 'https://files.catbox.moe/tiny12.webp';
        globalThis.fetch = async () => new Response(n++ === 0 ? link : small);
        const result = (await (await post(body,headers)).json()).results[0];
        assert.ok(validResult(result));
        assert.equal(new URL(result.thumbnail).searchParams.get('default'),small);
        assert.equal(result.url,link);
        assert.equal(n,2);
    });
    it('rejects invalid inputs, anonymous, suspended, cross-site and production requests',async () => {
        assert.equal((await post(image,{Cookie:''})).status,401);
        assert.equal((await post(image,{Origin:'https://other.test'})).status,403);
        assert.equal((await post(image,{'Content-Length':'7000000'})).status,413);
        assert.equal((await post(Buffer.alloc(128))).status,400);
        assert.equal((await post(Buffer.concat(Array(5).fill(image)))).status,400);
        db.exec("UPDATE users SET status='suspended'");
        assert.equal((await post()).status,401);
        delete env.IMGBED_RUNTIME_SCOPE;
        assert.equal((await post()).status,404);
        assert.equal(calls.length,0);
    });
    it('reserves before forwarding and fails closed on account/global exhaustion or broken counters',async () => {
        const seed = (total,u1,day = new Date().toISOString().slice(0,10)) => db.db.prepare(
            "INSERT OR REPLACE INTO other_data(key,value,type) VALUES ('imgbed.catbox.staging',?,'storage-budget')").run(JSON.stringify({day,total,u1}));
        seed(99,99);
        assert.equal((await post(Buffer.concat([image,image]))).status,429);
        const pair = await Promise.all([post(),post()]);
        assert.deepEqual(pair.map(r=>r.status).sort(),[200,429]);
        seed(1000,0);
        assert.equal((await post()).status,429);
        seed(1000,100,'2000-01-01');
        assert.equal((await post()).status,200);
        db.exec("UPDATE other_data SET value='broken' WHERE key='imgbed.catbox.staging'");
        assert.equal((await post()).status,503);
        assert.equal(calls.length,2);
    });
});
