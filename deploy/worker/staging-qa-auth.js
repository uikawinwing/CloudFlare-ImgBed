import { isDiscordAuthConfigured } from '../../functions/utils/auth/discordIdentity.js';
import { rejectCrossSiteMutation } from '../../functions/utils/auth/mutationSecurity.js';
import { createSession } from '../../functions/utils/auth/sessionManager.js';
import { STAGING_QA_ID, STAGING_QA_ORIGIN, STAGING_QA_RUNTIME } from '../../functions/utils/auth/stagingQaPolicy.js';

const username = 'ImgBed QA';
const digestPattern = /^[0-9a-f]{64}$/;

const reply = (status, headers = {}) => new Response(null, { status, headers: { 'Cache-Control': 'no-store', ...headers } });

export async function signInQaMember(request, env) {
    const url = new URL(request.url);
    const verifier = env.STAGING_QA_KEY_SHA256;
    if (env[STAGING_QA_RUNTIME] !== true || url.origin !== STAGING_QA_ORIGIN || !digestPattern.test(verifier || '') || !isDiscordAuthConfigured(env)) return reply(404);
    if (request.method !== 'POST') return reply(405, { Allow: 'POST' });
    if (url.search) return reply(400);
    if (rejectCrossSiteMutation(request)) return reply(403);
    const bearer = /^Bearer ([0-9a-f]{64})$/i.exec(request.headers.get('Authorization') || '')?.[1];
    if (!bearer) return reply(401);
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(bearer)));
    let difference = 0;
    for (let i = 0; i < digest.length; i++) difference |= digest[i] ^ parseInt(verifier.slice(i * 2, i * 2 + 2), 16);
    if (difference !== 0) return reply(401);

    const now = Date.now();
    const member = await env.img_d1.prepare(`INSERT INTO users (discord_id, username, role, status, last_login_at, created_at, updated_at)
        VALUES (?, ?, 'member', 'active', ?, ?, ?)
        ON CONFLICT(discord_id) DO UPDATE SET last_login_at = excluded.last_login_at, updated_at = excluded.updated_at
        WHERE users.role = 'member' AND users.status = 'active'
        RETURNING public_handle`).bind(STAGING_QA_ID, username, now, now, now).first();
    if (!member) return reply(403);
    const identity = { id: STAGING_QA_ID, username, avatar: null, role: 'member', publicHandle: member.public_handle,
        provider: 'staging-qa', qaAudienceKey: verifier };
    const { cookie } = await createSession(env, 'user', '', { identity, maxAgeSeconds: 3600, secure: true });
    return reply(204, { 'Set-Cookie': cookie });
}
