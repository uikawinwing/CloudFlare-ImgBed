import { createDiscordSession, isDiscordAuthConfigured, sanitizeReturnTo } from '../../../utils/auth/discordIdentity.js';
import { clearDiscordRegistration, completeDiscordRegistration, TERMS_VERSION } from '../../../utils/auth/discordRegistration.js';
import { rejectCrossSiteMutation } from '../../../utils/auth/mutationSecurity.js';

export async function onRequestPost({ request, env }) {
    const headers = new Headers({ 'Cache-Control': 'no-store' });
    if (rejectCrossSiteMutation(request) || request.headers.get('Origin') !== new URL(request.url).origin) {
        return Response.json({ error: '请在本站完成注册。' }, { status: 403, headers });
    }
    if (request.headers.get('X-ImgBed-Accept-Terms') !== TERMS_VERSION) {
        return Response.json({ error: '请重新加载页面，阅读并同意当前版本的使用条款。' }, { status: 400, headers });
    }
    if (!isDiscordAuthConfigured(env)) {
        return Response.json({ error: 'Discord 登录暂时不可用，请稍后再试。' }, { status: 503, headers });
    }
    const registrationId = request.headers.get('X-ImgBed-Registration');
    const registered = await completeDiscordRegistration(env.img_d1, request, registrationId);
    if (!registered) {
        return Response.json({ error: '此次注册已失效。请重新使用 Discord 登录。' }, { status: 410, headers });
    }
    headers.append('Set-Cookie', clearDiscordRegistration(registrationId));
    headers.append('Set-Cookie', (await createDiscordSession(env, registered.identity)).cookie);
    return Response.json({ returnTo: sanitizeReturnTo(registered.returnTo) }, { headers });
}
