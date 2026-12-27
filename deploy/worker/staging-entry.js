import worker from './index.js';
import { signInQaMember } from './staging-qa-auth.js';
import { STAGING_QA_RUNTIME } from '../../functions/utils/auth/stagingQaPolicy.js';

export default {
    fetch(request, env, ctx) {
        const stagingEnv = env.STAGING_QA_KEY_SHA256 ? { ...env, [STAGING_QA_RUNTIME]: true } : env;
        if (new URL(request.url).pathname === '/api/auth/staging-qa') return signInQaMember(request, stagingEnv);
        return worker.fetch(request, { ...stagingEnv, IMGBED_RUNTIME_SCOPE: 'staging' }, ctx);
    },
};
