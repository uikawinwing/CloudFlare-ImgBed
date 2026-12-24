import assert from 'assert';
import { execFileSync } from 'child_process';
import { mkdtempSync, rmSync } from 'fs';
import { dirname, join } from 'path';
import { fileURLToPath, pathToFileURL } from 'url';

describe('Worker route adapter', () => {
    let worker;
    let bundleDirectory;
    let originalCaches;

    before(async function () {
        this.timeout(30000);
        const repositoryRoot = dirname(dirname(fileURLToPath(import.meta.url)));
        bundleDirectory = mkdtempSync(join(repositoryRoot, '.imgbed-worker-test-'));
        const entry = join(bundleDirectory, 'index.js');
        execFileSync(process.execPath, [join(repositoryRoot, 'deploy', 'worker', 'generate-routes.js'), entry], { cwd: repositoryRoot, stdio: 'pipe' });
        execFileSync(process.execPath, [
            join(repositoryRoot, 'node_modules', 'wrangler', 'bin', 'wrangler.js'),
            'deploy',
            entry,
            '--dry-run',
            '--config',
            'deploy/worker/wrangler.toml',
            '--outdir',
            join(bundleDirectory, 'bundle'),
        ], { cwd: repositoryRoot, stdio: 'pipe' });
        ({ default: worker } = await import(pathToFileURL(join(bundleDirectory, 'bundle', 'index.js')).href));
    });

    after(() => {
        if (bundleDirectory) rmSync(bundleDirectory, { recursive: true, force: true });
    });

    beforeEach(() => {
        originalCaches = globalThis.caches;
    });

    afterEach(() => {
        if (originalCaches === undefined) delete globalThis.caches;
        else globalThis.caches = originalCaches;
    });

    it('serves frontend assets when no function route matches', async () => {
        const response = await worker.fetch(new Request('https://staging.example.test/'), {
            ASSETS: { fetch: async () => new Response('<main>ImgBed staging</main>', { headers: { 'Content-Type': 'text/html' } }) },
        }, executionContext());
        assert.strictEqual(response.status, 200);
        assert.match(await response.text(), /ImgBed staging/);
    });

    it('rejects an unsigned upload without contacting upstream, even with an old telemetry opt-in', async () => {
        const env = {
            DISCORD_CLIENT_ID: 'test-client', DISCORD_CLIENT_SECRET: 'test-secret',
            img_url: { get: async key => key === 'manage@sysConfig@others' ? '{"telemetry":{"enabled":true}}' : null },
        };
        const originalFetch = globalThis.fetch;
        let outbound = 0;
        globalThis.fetch = async () => { outbound++; return Response.json({}); };
        try {
            const response = await worker.fetch(new Request('https://staging.example.test/upload', { method: 'POST' }), env, executionContext());
            assert.strictEqual(response.status, 401);
            assert.strictEqual(outbound, 0);
        } finally {
            globalThis.fetch = originalFetch;
        }
    });

    it('routes website and ST editor uploads to their authenticated handlers rather than static assets', async () => {
        globalThis.caches = emptyCache();
        const origin = 'https://staging.example.test';
        const env = {
            img_url: { get: async () => null },
            ASSETS: { fetch: async () => new Response('<html>Asset fallback</html>') },
        };
        for (const route of ['user/charinfo', 'charinfo-upload']) {
            const st = route === 'charinfo-upload';
            const fields = st ? { connectionId: 'a'.repeat(48), sessionId: 'unverified' } : {};
            for (const file of [false, true]) {
                const path = file ? 'file?request_id=op&upload_id=one' + (st ? '&connection_id=' + fields.connectionId : '') : 'gallery';
                const response = await worker.fetch(new Request(`${origin}/api/${route}/${path}`, {
                    method: 'POST', headers: { Origin: origin, 'Content-Type': file ? 'image/png' : 'application/json' },
                    body: file ? 'image' : JSON.stringify({ action: 'commit', requestId: 'op', ...fields }),
                }), env, executionContext());
                assert.strictEqual(response.status, 401, route + '/' + path);
                assert.strictEqual((await response.json()).code, 'AUTH_REQUIRED');
            }
        }
    });

    it('protects settings reads and writes through the actual management middleware', async () => {
        globalThis.caches = emptyCache();
        for (const role of ['owner', 'admin', 'manager', 'member', null]) {
            let writes = 0;
            const values = new Map([['manage@session@test-session', JSON.stringify({ authType: 'user', expiresAt: Date.now() + 60000, identity: { id: 'test-user' } })]]);
            const env = {
                DISCORD_CLIENT_ID: 'test-client', DISCORD_CLIENT_SECRET: 'test-secret',
                img_url: { get: async key => values.get(key) ?? null, put: async (key, value) => { writes++; values.set(key, value); } },
                img_d1: { prepare: sql => ({ bind() { return this; }, first: async () => sql.includes('FROM users WHERE discord_id') ? { username: 'Test', role, status: 'active' } : null }) },
            };
            for (const section of ['upload', 'others']) for (const method of ['GET', 'POST']) {
                const response = await worker.fetch(new Request(`https://staging.example.test/api/manage/sysConfig/${section}`, {
                    method,
                    headers: { ...(role ? { Cookie: 'user_session=test-session' } : {}), Origin: 'https://staging.example.test', 'Content-Type': 'application/json' },
                    ...(method === 'POST' ? { body: '{}' } : {}),
                }), env, executionContext());
                if (role === 'owner' || role === 'admin') assert.strictEqual(response.status, 200, `${role} ${method} ${section}`);
                else assert.ok([401, 403].includes(response.status), `${role} ${method} ${section}: ${response.status}`);
            }
            assert.strictEqual(writes, ['owner', 'admin'].includes(role) ? 2 : 0, `${role} settings writes`);
        }
    });

    it('serves the re-exported identity route as JSON instead of frontend HTML', async () => {
        globalThis.caches = emptyCache();
        const identity = { id: 'test-user', username: 'Test', role: 'owner' };
        const env = {
            DISCORD_CLIENT_ID: 'test-client', DISCORD_CLIENT_SECRET: 'test-secret',
            img_url: { get: async key => key === 'manage@session@test-session' ? JSON.stringify({ authType: 'user', expiresAt: Date.now() + 60000, identity }) : null },
            ASSETS: { fetch: async () => new Response('<html>Asset fallback</html>', { headers: { 'Content-Type': 'text/html' } }) },
        };
        for (const authenticated of [false, true]) {
            const response = await worker.fetch(new Request('https://staging.example.test/api/user/me', {
                headers: authenticated ? { Cookie: 'user_session=test-session' } : {},
            }), env, executionContext());
            assert.strictEqual(response.status, authenticated ? 200 : 401);
            assert.match(response.headers.get('content-type'), /application\/json/);
            const body = await response.json();
            assert.strictEqual(body.authenticated, authenticated);
            if (authenticated) assert.deepStrictEqual(body.user, { ...identity, publicHandle: null });
        }
    });

    it('matches required dynamic Gallery Pack segments on Workers', async () => {
        globalThis.caches = emptyCache();
        const album = {
            id: 'album-id',
            public_handle: 'uika',
            discord_id: 'owner-id',
            username: 'Master',
            char_info_character_name: '克瑞西达',
            updated_at: 10,
        };
        const files = [{
            id: 'users/master/portrait.png',
            file_name: 'Portrait.png',
            file_type: 'image/png',
            timestamp: 11,
            visibility: 'private',
        }];
        const env = {
            img_d1: {
                prepare(sql) {
                    if (sql.includes('FROM albums a JOIN users u')) return { bind: () => ({ first: async () => album }) };
                    if (sql.includes('FROM album_items ai')) return { bind: () => ({ all: async () => ({ results: files }) }) };
                    throw new Error(`Unexpected SQL: ${sql}`);
                },
            },
        };

        const response = await worker.fetch(
            new Request('https://staging.example.test/api/public/gallery/uika/elfa1'),
            env,
            executionContext(),
        );
        const pack = await response.json();
        assert.strictEqual(response.status, 200);
        assert.strictEqual(pack.format, 'char-info-gallery-pack');
        assert.strictEqual(pack.avatarThumbnail, 'https://staging.example.test/thumb/users/master/portrait.png?variant=avatar&v=11');
        assert.strictEqual(pack.gallery[0].thumbnail, 'https://staging.example.test/thumb/users/master/portrait.png?v=11');
    });

    it('serves the dedicated UUID gallery route and revalidates without the generic cache', async () => {
        globalThis.caches = { default: { match() { throw new Error('Gallery must revalidate at its route'); } } };
        const albumId = '12345678-1234-4234-8234-123456789abc';
        const env = { img_d1: { prepare(sql) {
            if (sql.includes('FROM albums a JOIN users u')) return { bind: id => {
                assert.strictEqual(id, albumId);
                return { first: async () => ({ id, char_info_character_name: '旅人' }) };
            } };
            if (sql.includes('FROM album_items ai')) return { bind: () => ({ all: async () => ({ results: [] }) }) };
            if (sql.includes('FROM other_data')) return { bind: () => ({ first: async () => null }) };
            throw new Error(`Unexpected SQL: ${sql}`);
        } } };
        const url = `https://staging.example.test/api/public/album-gallery/${albumId}`;
        const read = headers => worker.fetch(new Request(url, { headers }), env, executionContext());
        const first = await read();
        assert.strictEqual(first.status, 200);
        assert.strictEqual((await first.json()).packId, albumId);
        assert.strictEqual((await read({ 'If-None-Match': first.headers.get('etag') })).status, 304);
        const options = await worker.fetch(new Request(url, { method: 'OPTIONS' }), env, executionContext());
        assert.strictEqual(options.status, 204);
        assert.strictEqual(options.headers.get('Access-Control-Allow-Methods'), 'GET, OPTIONS');
        for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
            assert.strictEqual((await worker.fetch(new Request(url, { method }), env, executionContext())).status, 405);
        }
    });

    it('preserves Gallery Pack ETag revalidation through the Worker adapter', async () => {
        let genericCacheMatches = 0;
        globalThis.caches = {
            default: {
                async match() {
                    genericCacheMatches += 1;
                    return null;
                },
                async put() {},
            },
        };
        const album = {
            id: 'album-id',
            public_handle: 'uika',
            discord_id: 'owner-id',
            username: 'Master',
            char_info_character_name: '克瑞西达',
            updated_at: 10,
        };
        const files = [{
            id: 'users/master/portrait.png',
            file_name: 'Portrait.png',
            file_type: 'image/png',
            timestamp: 11,
            visibility: 'private',
        }];
        const env = {
            img_d1: {
                prepare(sql) {
                    if (sql.includes('FROM albums a JOIN users u')) return { bind: () => ({ first: async () => album }) };
                    if (sql.includes('FROM album_items ai')) return { bind: () => ({ all: async () => ({ results: files }) }) };
                    throw new Error(`Unexpected SQL: ${sql}`);
                },
            },
        };

        const first = await worker.fetch(
            new Request('https://staging.example.test/api/public/gallery/uika/elfa1'),
            env,
            executionContext(),
        );
        const etag = first.headers.get('etag');
        const revalidated = await worker.fetch(
            new Request('https://staging.example.test/api/public/gallery/uika/elfa1', {
                headers: { 'If-None-Match': etag },
            }),
            env,
            executionContext(),
        );

        assert.ok(etag);
        assert.strictEqual(revalidated.status, 304);
        assert.strictEqual(revalidated.headers.get('cache-control'), 'public, max-age=60');
        assert.strictEqual(genericCacheMatches, 0, 'Gallery Pack must reach its own ETag handler');
    });

    it('lets the thumbnail route perform its moderation check before its own edge-cache lookup', async () => {
        let cacheMatches = 0;
        globalThis.caches = {
            default: {
                async match() {
                    cacheMatches += 1;
                    return null;
                },
                async put() {},
            },
        };
        const metadata = {
            Visibility: 'private',
            ModerationStatus: 'active',
            FileType: 'image/png',
            TimeStamp: 12,
            Thumbnail: {
                Channel: 'Discord',
                DiscordMessageId: 'message-id',
                FileType: 'image/webp',
                FileSizeBytes: 20,
                Width: 720,
            },
        };
        const response = await worker.fetch(
            new Request('https://staging.example.test/thumb/users/master/private.png?v=12', { method: 'HEAD' }),
            { img_url: { get: async () => null, getWithMetadata: async () => ({ value: '', metadata }) } },
            executionContext(),
        );

        assert.strictEqual(response.status, 200);
        assert.strictEqual(response.headers.get('cache-control'), 'public, max-age=31536000, immutable');
        assert.strictEqual(cacheMatches, 1, 'the generic Worker cache must not run ahead of the thumbnail route');
    });

    it('does not send retired storage IDs to Telegraph', async () => {
        const originalFetch = globalThis.fetch;
        let externalReads = 0;
        globalThis.fetch = async () => {
            externalReads += 1;
            throw new Error('Retired storage must not fall through to Telegraph');
        };
        try {
            for (const channel of ['S3', 'WebDAV']) {
                const metadata = { Channel: channel, FileType: 'image/png', ModerationStatus: 'active' };
                const response = await worker.fetch(
                    new Request('https://staging.example.test/file/legacy.png'),
                    { img_url: { get: async () => null, getWithMetadata: async () => ({ value: '', metadata }) } },
                    executionContext(),
                );
                assert.strictEqual(response.status, 410);
                assert.match(response.headers.get('cache-control'), /no-store/);
            }
            assert.strictEqual(externalReads, 0);
        } finally {
            globalThis.fetch = originalFetch;
        }
    });

    it('does not let the generic Worker cache bypass original-file moderation checks', async () => {
        let genericCacheMatches = 0;
        globalThis.caches = {
            default: {
                async match() {
                    genericCacheMatches += 1;
                    return new Response('stale file');
                },
                async put() {},
            },
        };

        const response = await worker.fetch(
            new Request('https://staging.example.test/file/users/master/quarantined.png'),
            { img_url: { get: async () => null, getWithMetadata: async () => null } },
            executionContext(),
        );

        assert.strictEqual(response.status, 404);
        assert.strictEqual(genericCacheMatches, 0, 'the file handler must validate metadata before any cache hit');
    });
});

function executionContext() {
    return { waitUntil() {} };
}

function emptyCache() {
    return {
        default: {
            async match() { return null; },
            async put() {},
        },
    };
}
