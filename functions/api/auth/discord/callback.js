import { buildCookie, createDiscordSession, discordUserProfile, exchangeDiscordCode, fetchEligibleDiscordUser, getCookie, isDiscordAuthConfigured, sanitizeReturnTo, signInDiscordUser } from '../../../utils/auth/discordIdentity.js';
import { beginDiscordRegistration } from '../../../utils/auth/discordRegistration.js';

export async function onRequestGet({ request, env }) {
    const url = new URL(request.url);
    const state = url.searchParams.get('state');
    const code = url.searchParams.get('code');
    if (!isDiscordAuthConfigured(env)) return new Response('Discord OAuth is not configured', { status: 503 });
    if (!state || state !== getCookie(request, 'discord_oauth_state') || !code) return new Response('Invalid OAuth state', { status: 400 });
    try {
        const token = await exchangeDiscordCode(env, code);
        const { user } = await fetchEligibleDiscordUser(token.access_token);
        const profile = discordUserProfile(user);
        const identity = await signInDiscordUser(env, profile);
        const returnTo = sanitizeReturnTo(getCookie(request, 'discord_oauth_return_to'));
        const headers = new Headers({ 'Cache-Control': 'no-store' });
        if (identity) {
            headers.set('Location', returnTo);
            headers.append('Set-Cookie', (await createDiscordSession(env, identity)).cookie);
        } else {
            const pending = await beginDiscordRegistration(env.img_d1, profile, returnTo);
            headers.set('Location', `/terms/?register=${pending.id}`);
            headers.append('Set-Cookie', pending.cookie);
        }
        headers.append('Set-Cookie', buildCookie('discord_oauth_state', '', 0));
        headers.append('Set-Cookie', buildCookie('discord_oauth_return_to', '', 0));
        return new Response(null, { status: 302, headers });
    } catch (error) {
        return new Response(error.message === 'Discord role is required' || error.message === 'Discord guild membership is required' ? 'Discord eligibility is required' : 'Discord sign-in failed', { status: 403 });
    }
}
