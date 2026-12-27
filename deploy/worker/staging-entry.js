import worker from './index.js';
import { signInQaMember } from './staging-qa-auth.js';
import { STAGING_QA_RUNTIME } from '../../functions/utils/auth/stagingQaPolicy.js';
import { STAGING_QA_ID, STAGING_QA_ORIGIN } from '../../functions/utils/auth/stagingQaPolicy.js';
import { validateSession } from '../../functions/utils/auth/sessionManager.js';
import { rejectCrossSiteMutation } from '../../functions/utils/auth/mutationSecurity.js';

async function testCatbox(request, env) {
    const url = new URL(request.url);
    const reply = (status, body) => Response.json(body, { status, headers: { 'Cache-Control': 'private, no-store' } });
    if (url.origin !== STAGING_QA_ORIGIN || url.search || Date.now() >= Date.parse('2026-12-27T15:45:00Z')) return reply(404, 'closed');
    if (request.method !== 'POST') return reply(405, 'post-only');
    if (request.headers.get('Origin') !== STAGING_QA_ORIGIN || rejectCrossSiteMutation(request)) return reply(403, 'origin');
    const session = await validateSession(env, request, 'user');
    if (!session.valid || session.qaMember?.id !== STAGING_QA_ID) return reply(403, 'qa-only');
    const length = Number(request.headers.get('Content-Length'));
    if (length < 1174763 || length > 1178859 || !request.headers.get('Content-Type')?.startsWith('multipart/form-data;')) return reply(400, 'input');
    const incoming = await request.formData();
    const file = incoming.get('png');
    const key = incoming.get('account');
    if (!(file instanceof File) || file.size !== 1174763 || (key !== null && (typeof key !== 'string' || !/^[a-zA-Z0-9_-]{8,256}$/.test(key)))) return reply(400, 'invalid');
    const png = await file.arrayBuffer();
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', png));
    if (Array.from(digest, b => b.toString(16).padStart(2, '0')).join('') !== 'abc886a0b7cc38030e42e4a81a32a4cb8ea137879fbcffa8310a66a4be24e38a') return reply(400, 'image-mismatch');
    const form = new FormData();
    form.set('reqtype', 'fileupload');
    if (key) form.set('userhash', key);
    form.set('fileToUpload', new Blob([png], {type:'image/png'}), 'test.png');
    const encoded = new Response(form);
    const res = await fetch('https://catbox.moe/user/api.php', {
        method: 'POST', body: await encoded.arrayBuffer(), redirect: 'manual',
        headers: { 'Content-Type': encoded.headers.get('Content-Type'), 'User-Agent':'Charatopia-Staging/1.0 (image upload test)' }
    });
    const raw = (await res.text()).trim();
    const valid = res.ok && /^https:\/\/files\.catbox\.moe\/[a-zA-Z0-9]+\.png$/.test(raw);
    const reason = valid ? 'ok' : /invalid uploader/i.test(raw) ? 'invalid-uploader' : /user ?hash|invalid user/i.test(raw) ? 'account-error' : 'other-response';
    return reply(200, { upstream: res.status, colo: request.cf?.colo, url: valid ? raw : null, reason,
        server: res.headers.get('server'), type: res.headers.get('content-type'), ray: res.headers.get('cf-ray') });
}

export default {
    fetch(request, env, ctx) {
        const stagingEnv = env.STAGING_QA_KEY_SHA256 ? { ...env, [STAGING_QA_RUNTIME]: true } : env;
        if (new URL(request.url).pathname === '/api/qa/catbox-once') return testCatbox(request, stagingEnv);
        if (new URL(request.url).pathname === '/api/auth/staging-qa') return signInQaMember(request, stagingEnv);
        return worker.fetch(request, { ...stagingEnv, IMGBED_RUNTIME_SCOPE: 'staging' }, ctx);
    },
};
