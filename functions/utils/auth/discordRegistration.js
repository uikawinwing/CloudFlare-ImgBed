import { buildCookie, getCookie, makeOAuthState, resolveAppRole } from './discordIdentity.js';

export const TERMS_VERSION = '0.1.0';
const pendingSeconds = 30 * 60;

const pendingKey = id => `discord-registration:pending:${id}`;
const pendingCookie = id => `__Host-imgbed-registration-${id}`;

async function registrationId(token) {
    const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token));
    return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('');
}

export async function beginDiscordRegistration(db, profile, returnTo) {
    const token = makeOAuthState();
    const id = await registrationId(token);
    const now = Date.now();
    const pending = { profile, returnTo, expiresAt: now + pendingSeconds * 1000 };
    await db.batch([
        db.prepare("DELETE FROM other_data WHERE type = 'discord_registration_pending' AND json_extract(value, '$.expiresAt') <= ?").bind(now),
        db.prepare("INSERT INTO other_data (key, value, type) VALUES (?, ?, 'discord_registration_pending')").bind(pendingKey(id), JSON.stringify(pending)),
    ]);
    return { id, cookie: buildCookie(pendingCookie(id), token, pendingSeconds) };
}

export function clearDiscordRegistration(id) {
    return buildCookie(pendingCookie(id), '', 0);
}

export async function completeDiscordRegistration(db, request, id) {
    if (!/^[a-f0-9]{64}$/.test(id || '')) return null;
    const token = getCookie(request, pendingCookie(id));
    if (!/^[a-f0-9]{48}$/.test(token || '') || await registrationId(token) !== id) return null;
    const key = pendingKey(id);
    const row = await db.prepare("SELECT value FROM other_data WHERE key = ? AND type = 'discord_registration_pending'").bind(key).first();
    if (!row) return null;
    const now = Date.now();
    const { profile, returnTo, expiresAt } = JSON.parse(row.value);
    if (expiresAt <= now) return null;

    const consentKey = `discord-registration:terms:${profile.id}:${TERMS_VERSION}`;
    const consent = JSON.stringify({ version: TERMS_VERSION, acceptedAt: now, registrationId: id });
    const role = resolveAppRole(profile.id);
    const [accepted, registered] = await db.batch([
        db.prepare(`UPDATE other_data SET key = ?, value = ?, type = 'discord_terms_acceptance'
            WHERE key = ? AND value = ? AND NOT EXISTS (SELECT 1 FROM users WHERE discord_id = ?)`)
            .bind(consentKey, consent, key, row.value, profile.id),
        db.prepare(`INSERT INTO users (discord_id, username, avatar, role, status, used_bytes, last_login_at, created_at, updated_at)
            SELECT ?, ?, ?, ?, 'active', 0, ?, ?, ? FROM other_data WHERE key = ? AND value = ?
            ON CONFLICT(discord_id) DO NOTHING`)
            .bind(profile.id, profile.username, profile.avatar, role, now, now, now, consentKey, consent),
    ]);
    if (!accepted.meta.changes || !registered.meta.changes) return null;
    return { identity: { ...profile, role, publicHandle: null }, returnTo };
}
