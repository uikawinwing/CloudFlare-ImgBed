import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { signInQaMember } from '../deploy/worker/staging-qa-auth.js';
import { STAGING_QA_ID, STAGING_QA_ORIGIN, STAGING_QA_RUNTIME } from '../functions/utils/auth/stagingQaPolicy.js';
import { onRequestGet as me } from '../functions/api/user/me.js';
import { onRequestGet as listFiles } from '../functions/api/user/files/index.js';
import { authenticate, AUTH_SCOPE } from '../functions/utils/auth/authCore.js';
import { TestD1 } from './helpers/d1.js';

const schema = readFileSync(new URL('../database/init.sql', import.meta.url), 'utf8');
const endpoint = STAGING_QA_ORIGIN + '/api/auth/staging-qa';

describe('staging QA member sign-in', () => {
    let db, env, key;
    beforeEach(() => {
        db = new TestD1();
        db.exec(schema);
        key = randomBytes(32).toString('hex');
        env = { img_d1: db, [STAGING_QA_RUNTIME]: true,
            DISCORD_CLIENT_ID: 'fixture', DISCORD_CLIENT_SECRET: 'fixture',
            STAGING_QA_KEY_SHA256: createHash('sha256').update(key).digest('hex') };
    });
    afterEach(() => db.db.close());

    const login = (url = endpoint, options = {}, bindings = env) => signInQaMember(new Request(url, {
        method: 'POST', ...options, headers: { Authorization: 'Bearer ' + key, ...options.headers },
    }), bindings);
    const cookieRequest = (cookie, path) => new Request(STAGING_QA_ORIGIN + path, { headers: { Cookie: cookie } });
    const countUsers = () => db.db.prepare('SELECT COUNT(*) AS n FROM users').get().n;

    it('never enrolls a user without the enabled staging origin, method, and correct bearer', async () => {
        for (const [url, options, bindings, expected] of [
            ['https://example.test/api/auth/staging-qa', {}, env, 404],
            [endpoint, {}, { ...env, [STAGING_QA_RUNTIME]: false }, 404],
            [endpoint, {}, { ...env, STAGING_QA_KEY_SHA256: '' }, 404],
            [endpoint, {}, { ...env, DISCORD_CLIENT_SECRET: '' }, 404],
            [endpoint, { method: 'GET' }, env, 405],
            [endpoint + '?id=ignored', {}, env, 400],
            [endpoint, { headers: { Origin: 'https://another.test' } }, env, 403],
            [endpoint, { headers: { 'Sec-Fetch-Site': 'cross-site' } }, env, 403],
            [endpoint, { headers: { Authorization: '' } }, env, 401],
            [endpoint, { headers: { Authorization: 'Bearer ' + randomBytes(32).toString('hex') } }, env, 401],
        ]) {
            const res = await login(url, options, bindings);
            assert.equal(res.status, expected);
            assert.equal(res.headers.has('Set-Cookie'), false);
            assert.equal(res.headers.get('Cache-Control'), 'no-store');
        }
        assert.equal(countUsers(), 0);
    });

    it('issues one-hour member sessions for only the fixed QA identity and cannot read the admin listing', async () => {
        const res = await login(endpoint, { headers: { Origin: STAGING_QA_ORIGIN }, body: JSON.stringify({ id: 'other', role: 'owner' }) });
        assert.equal(res.status, 204);
        assert.equal(await res.text(), '');
        assert.equal(res.headers.get('Cache-Control'), 'no-store');
        const cookieHeader = res.headers.get('Set-Cookie');
        for (const flag of ['HttpOnly', 'Secure', 'SameSite=Strict', 'Max-Age=3600']) assert.ok(cookieHeader.includes(flag));
        const cookie = cookieHeader.split(';')[0];
        const profile = await me({ env, request: cookieRequest(cookie, '/api/user/me') });
        assert.equal(profile.status, 200);
        const { user } = await profile.json();
        assert.equal(user.id, STAGING_QA_ID);
        assert.equal(user.username, 'ImgBed QA');
        assert.equal(user.role, 'member');
        assert.equal(user.qaAudienceKey, undefined);
        assert.equal((await listFiles({ env, request: cookieRequest(cookie, '/api/user/files') })).status, 200);
        const admin = await authenticate({ env, request: cookieRequest(cookie, '/api/manage/list'), authScope: AUTH_SCOPE.ADMIN });
        assert.equal(admin.authorized, false);
        assert.equal((await login()).status, 204);
        assert.equal(countUsers(), 1);
    });

    it('invalidates existing QA cookies after disabling or rotating the staging credential, and outside the staging origin/entry', async () => {
        const issued = await login();
        assert.equal(issued.status, 204);
        const cookie = issued.headers.get('Set-Cookie').split(';')[0];
        for (const [bindings, url] of [
            [{ ...env, [STAGING_QA_RUNTIME]: false }, STAGING_QA_ORIGIN + '/api/user/me'],
            [{ ...env, STAGING_QA_KEY_SHA256: '' }, STAGING_QA_ORIGIN + '/api/user/me'],
            [{ ...env, STAGING_QA_KEY_SHA256: randomBytes(32).toString('hex') }, STAGING_QA_ORIGIN + '/api/user/me'],
            [env, 'https://example.test/api/user/me'],
        ]) {
            const response = await me({ env: bindings, request: new Request(url, { headers: { Cookie: cookie } }) });
            assert.equal(response.status, 401);
        }
    });

    it('refuses new and existing sessions for suspended or promoted QA rows without overwriting their status or role', async () => {
        const issued = await login();
        assert.equal(issued.status, 204);
        const cookie = issued.headers.get('Set-Cookie').split(';')[0];
        for (const [role, status] of [['member', 'suspended'], ['manager', 'active'], ['admin', 'active'], ['owner', 'active']]) {
            db.db.prepare('UPDATE users SET role = ?, status = ? WHERE discord_id = ?').run(role, status, STAGING_QA_ID);
            const res = await login();
            assert.equal(res.status, 403);
            assert.equal(res.headers.has('Set-Cookie'), false);
            assert.equal((await me({ env, request: cookieRequest(cookie, '/api/user/me') })).status, 401);
            const current = db.db.prepare('SELECT role, status FROM users WHERE discord_id = ?').get(STAGING_QA_ID);
            assert.equal(current.role, role);
            assert.equal(current.status, status);
        }
    });
});
