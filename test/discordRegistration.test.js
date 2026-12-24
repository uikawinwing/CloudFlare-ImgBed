import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { TestD1 } from './helpers/d1.js';
import { onRequestGet as discordCallback } from '../functions/api/auth/discord/callback.js';
import { onRequestPost as register } from '../functions/api/auth/discord/register.js';
import { DISCORD_REQUIRED_ROLE_ID, getDiscordIdentity } from '../functions/utils/auth/discordIdentity.js';
import { TERMS_VERSION } from '../functions/utils/auth/discordRegistration.js';

const origin = 'https://imgbed.example';
const returnTo = '/account/?view=albums&bridge=charinfo&album=summer';
const schema = readFileSync(new URL('../database/init.sql', import.meta.url), 'utf8');

describe('Discord registration terms', () => {
    let db, env, kv, discordUser;
    const originalFetch = globalThis.fetch;

    beforeEach(() => {
        db = new TestD1();
        db.exec(schema);
        kv = new Map();
        env = { img_d1: db, DISCORD_CLIENT_ID: 'fixture', DISCORD_CLIENT_SECRET: 'fixture', img_url: {
            get: async key => kv.get(key) ?? null,
            put: async (key, value) => kv.set(key, value),
        } };
        discordUser = 'new-discord-user';
        globalThis.fetch = async url => {
            if (url === 'https://discord.com/api/oauth2/token') return Response.json({ access_token: 'fixture' });
            if (url === 'https://discord.com/api/users/@me') return Response.json({ id: discordUser, username: 'Discord fixture' });
            assert.match(url, /^https:\/\/discord\.com\/api\/users\/@me\/guilds\//);
            return Response.json({ roles: [DISCORD_REQUIRED_ROLE_ID] });
        };
    });

    afterEach(() => {
        globalThis.fetch = originalFetch;
        db.db.close();
    });

    const callback = (state = 'fixture-state') => discordCallback({ env, request: new Request(
        `${origin}/api/auth/discord/callback?state=${state}&code=fixture`,
        { headers: { Cookie: `discord_oauth_state=fixture-state; discord_oauth_return_to=${encodeURIComponent(returnTo)}` } },
    ) });
    const cookie = (response, prefix) => response.headers.getSetCookie().find(value => value.startsWith(prefix))?.split(';')[0];
    const users = () => db.db.prepare('SELECT discord_id, role FROM users ORDER BY discord_id').all();
    const consents = () => db.db.prepare("SELECT value FROM other_data WHERE type = 'discord_terms_acceptance'").all().map(row => JSON.parse(row.value));

    async function registration() {
        const response = await callback();
        assert.equal(response.status, 302);
        assert.equal(cookie(response, 'user_session='), undefined);
        const url = new URL(response.headers.get('Location'), origin);
        assert.equal(url.pathname, '/terms/');
        const id = url.searchParams.get('register');
        assert.match(id, /^[a-f0-9]{64}$/);
        const pending = cookie(response, `__Host-imgbed-registration-${id}=`);
        assert.ok(pending);
        assert.ok(!url.href.includes(pending.split('=')[1]));
        return { id, pending };
    }

    const accept = ({ id, pending }, overrides = {}) => register({ env, request: new Request(`${origin}/api/auth/discord/register`, {
        method: 'POST', headers: { Origin: origin, Cookie: pending, 'X-ImgBed-Registration': id, 'X-ImgBed-Accept-Terms': TERMS_VERSION, ...overrides },
    }) });

    it('creates a new account, consent record and session only after explicit, current-version acceptance', async () => {
        assert.equal((await callback('wrong-state')).status, 400);
        const attempt = await registration();
        assert.deepEqual(users(), []);
        assert.deepEqual(consents(), []);
        assert.equal(kv.size, 0);
        for (const [headers, status] of [
            [{ 'X-ImgBed-Accept-Terms': '' }, 400],
            [{ 'X-ImgBed-Accept-Terms': 'old-version' }, 400],
            [{ Origin: 'https://another.example' }, 403],
            [{ Origin: '' }, 403],
            [{ Cookie: '' }, 410],
        ]) assert.equal((await accept(attempt, headers)).status, status);
        assert.deepEqual(users(), []);
        const results = await Promise.all([accept(attempt), accept(attempt)]);
        assert.deepEqual(results.map(result => result.status).sort(), [200, 410]);
        const accepted = results.find(result => result.ok);
        assert.deepEqual(await accepted.json(), { returnTo });
        assert.equal(users().length, 1);
        assert.equal(consents().length, 1);
        assert.equal(consents()[0].version, TERMS_VERSION);
        assert.equal(typeof consents()[0].acceptedAt, 'number');
        const identity = await getDiscordIdentity(env, new Request(origin, { headers: { Cookie: cookie(accepted, 'user_session=') } }));
        assert.equal(identity.id, discordUser);
        assert.equal((await accept(attempt)).status, 410);
    });

    it('binds each terms page to its own pending account and clears only its cookie', async () => {
        const first = await registration();
        discordUser = 'second-user';
        const second = await registration();
        const mismatched = await accept({ id: first.id, pending: second.pending });
        assert.equal(mismatched.status, 410);
        assert.equal(mismatched.headers.has('Set-Cookie'), false);
        assert.deepEqual(users(), []);
        const both = `${first.pending}; ${second.pending}`;
        const accepted = await accept(second, { Cookie: both });
        assert.equal(accepted.status, 200);
        assert.equal(cookie(accepted, `__Host-imgbed-registration-${second.id}=`), `__Host-imgbed-registration-${second.id}=`);
        assert.equal(cookie(accepted, `__Host-imgbed-registration-${first.id}=`), undefined);
        assert.equal((await accept(first)).status, 200);
        assert.deepEqual(users().map(user => user.discord_id), ['new-discord-user', 'second-user']);
    });

    it('rejects expired registration and rolls back consent if account insertion fails', async () => {
        const old = await registration();
        db.db.prepare("UPDATE other_data SET value = json_set(value, '$.expiresAt', 0) WHERE type = 'discord_registration_pending'").run();
        assert.equal((await accept(old)).status, 410);
        const fresh = await registration();
        db.failOnStatement = 1;
        await assert.rejects(accept(fresh), /forced batch failure/);
        db.failOnStatement = null;
        assert.deepEqual(users(), []);
        assert.deepEqual(consents(), []);
        assert.equal((await accept(fresh)).status, 200);
    });

    it('signs existing members in directly and still refuses suspended accounts', async () => {
        db.db.prepare("INSERT INTO users (discord_id, username, role, created_at, updated_at) VALUES (?, 'Existing', 'admin', 1, 1)").run(discordUser);
        const response = await callback();
        assert.equal(response.status, 302);
        assert.equal(response.headers.get('Location'), returnTo);
        assert.ok(cookie(response, 'user_session='));
        assert.equal(users()[0].role, 'admin');
        assert.deepEqual(consents(), []);
        db.db.prepare("UPDATE users SET status = 'suspended'").run();
        assert.equal((await callback()).status, 403);
    });
});
