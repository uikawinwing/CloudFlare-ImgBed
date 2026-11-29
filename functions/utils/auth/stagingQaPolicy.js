export const STAGING_QA_ID = 'qa-staging-member';
export const STAGING_QA_ORIGIN = 'https://imgbed-staging.uika.cc.cd';
// Wrangler variables cannot supply this capability. Only the staging entry point attaches it.
export const STAGING_QA_RUNTIME = Symbol('staging QA authentication');

export async function resolveQaSession(env, request, session) {
    const { identity } = session;
    if (!env[STAGING_QA_RUNTIME] || new URL(request.url).origin !== STAGING_QA_ORIGIN ||
        session.authType !== 'user' || identity.id !== STAGING_QA_ID || identity.provider !== 'staging-qa' ||
        identity.role !== 'member' || !env.STAGING_QA_KEY_SHA256 || identity.qaAudienceKey !== env.STAGING_QA_KEY_SHA256 ||
        !env.DISCORD_CLIENT_ID || !env.DISCORD_CLIENT_SECRET || !env.img_d1?.prepare) return null;
    // Suspension, removal and role changes invalidate existing cookies as well as new logins.
    const user = await env.img_d1.prepare(`SELECT username, avatar, public_handle FROM users
        WHERE discord_id = ? AND status = 'active' AND role = 'member'`).bind(STAGING_QA_ID).first();
    return user && { id: STAGING_QA_ID, username: user.username, avatar: user.avatar, publicHandle: user.public_handle, role: 'member' };
}
