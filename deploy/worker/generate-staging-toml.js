import { mkdirSync, writeFileSync } from 'fs';
import { dirname, join } from 'path';
import { fileURLToPath } from 'url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const outputPath = join(__dirname, 'wrangler.staging.toml');
const env = process.env;

const databaseId = env.STAGING_D1_DATABASE_ID?.trim();
if (!databaseId) {
    console.error('Missing STAGING_D1_DATABASE_ID. Refusing to start staging with an implicit/fallback database.');
    process.exit(1);
}

const workerName = env.STAGING_WORKER_NAME?.trim() || 'cloudflare-imgbed-staging';
const databaseName = env.STAGING_D1_DATABASE_NAME?.trim() || 'imgbed_staging_d1';
const kvNamespaceId = requiredEnv('STAGING_KV_NAMESPACE_ID');
const r2BucketName = requiredEnv('STAGING_R2_BUCKET_NAME');
const thumbnailsBucketName = requiredEnv('STAGING_THUMBNAILS_R2_BUCKET_NAME');
const uploadStagingBucketName = requiredEnv('STAGING_CHARINFO_UPLOAD_STAGING_BUCKET_NAME');
const publicBucket = requiredEnv('STAGING_PUBLIC_MEDIA_BUCKET_NAME');
if (publicBucket !== 'imgbed-staging-public-media' ||
    [r2BucketName, thumbnailsBucketName, uploadStagingBucketName].includes(publicBucket)) {
    throw new Error('Staging public media requires its dedicated staging bucket.');
}
const customDomain = normalizeCustomDomain(env.STAGING_WORKER_CUSTOM_DOMAIN);

let toml = `name = "${workerName}"
main = "staging-entry.js"
compatibility_date = "2026-08-25"
compatibility_flags = ["global_fetch_strictly_public"]
workers_dev = true

# Keep persisted troubleshooting data enabled on every deployment.
[observability]
enabled = true
redact_query_string = true

[observability.logs]
enabled = true
invocation_logs = true
persist = true
head_sampling_rate = 1

[observability.traces]
enabled = true
persist = true
head_sampling_rate = 0.1

[assets]
directory = "../../frontend-dist"
binding = "ASSETS"
not_found_handling = "single-page-application"
run_worker_first = ["/api", "/api/*", "/dav", "/dav/*", "/file", "/file/*", "/gallery", "/gallery/*", "/my-albums", "/my-files", "/random", "/random/*", "/thumb", "/thumb/*", "/upload", "/upload/*"]

[images]
binding = "IMAGES"

[[d1_databases]]
binding = "img_d1"
database_name = "${databaseName}"
database_id = "${databaseId}"
remote = true
`;

toml += `
[[kv_namespaces]]
binding = "img_url"
id = "${kvNamespaceId}"
remote = true
`;

toml += `
[[r2_buckets]]
binding = "img_r2"
bucket_name = "${r2BucketName}"
remote = true

[[r2_buckets]]
binding = "THUMBNAILS"
bucket_name = "${thumbnailsBucketName}"
remote = true

[[r2_buckets]]
binding = "CHARINFO_UPLOAD_STAGING"
bucket_name = "${uploadStagingBucketName}"
remote = true

[[r2_buckets]]
binding = "PUBLIC_MEDIA"
bucket_name = "${publicBucket}"
remote = true
`;

const workerVars = {};
if (env.STAGING_WORKER_VARS) {
    try {
        Object.assign(workerVars, JSON.parse(env.STAGING_WORKER_VARS));
    } catch (error) {
        console.error('STAGING_WORKER_VARS must be valid JSON:', error.message);
        process.exit(1);
    }
}

if (env.STAGING_DISCORD_CLIENT_ID?.trim()) {
    workerVars.DISCORD_CLIENT_ID = env.STAGING_DISCORD_CLIENT_ID.trim();
}
if (env.STAGING_DISCORD_CALLBACK_URL?.trim()) {
    workerVars.DISCORD_CALLBACK_URL = env.STAGING_DISCORD_CALLBACK_URL.trim();
}
// Enable the test identity only via its dedicated staging variable.
delete workerVars.STAGING_QA_KEY_SHA256;
if (env.STAGING_QA_KEY_SHA256) {
    if (!/^[0-9a-f]{64}$/.test(env.STAGING_QA_KEY_SHA256)) {
        console.error('STAGING_QA_KEY_SHA256 must be a lowercase SHA-256 hex digest.');
        process.exit(1);
    }
    workerVars.STAGING_QA_KEY_SHA256 = env.STAGING_QA_KEY_SHA256;
}

workerVars.PUBLIC_MEDIA_ORIGIN = 'https://cdn-staging.uika.cc.cd';
const workerVarEntries = Object.entries(workerVars);
if (workerVarEntries.length > 0) {
    toml += '\n[vars]\n';
    for (const [key, value] of workerVarEntries) {
        toml += `${key} = "${escapeTomlString(value)}"\n`;
    }
}

if (customDomain) {
    toml += `
[[routes]]
pattern = "${customDomain}"
custom_domain = true
`;
}

mkdirSync(dirname(outputPath), { recursive: true });
writeFileSync(outputPath, toml, 'utf8');

console.log(`Generated ${outputPath}`);
console.log(`Staging D1: ${databaseName} (${databaseId.slice(0, 8)}...)`);
console.log('D1 remote binding is enabled; production D1 variables are never read by this script.');
console.log(`Staging URL target: ${customDomain ? `https://${customDomain}` : `${workerName}.<account-subdomain>.workers.dev`}`);

function normalizeCustomDomain(value) {
    const hostname = String(value || '').trim().toLowerCase();
    if (!hostname) return '';
    if (!/^(?=.{1,253}$)(?![.-])(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(hostname)) {
        console.error('STAGING_WORKER_CUSTOM_DOMAIN must be a bare DNS hostname.');
        process.exit(1);
    }
    return hostname;
}

function requiredEnv(name) {
    const value = env[name]?.trim();
    if (!value) {
        console.error(`Missing ${name}. Refusing to generate an incomplete staging Worker configuration.`);
        process.exit(1);
    }
    return value;
}

function escapeTomlString(value) {
    return String(value).replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}
