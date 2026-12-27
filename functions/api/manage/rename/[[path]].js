import { putSizedStream } from '../../../utils/storageBudget.js';
import { purgeCFCache, purgeRandomFileListCache, purgePublicFileListCache } from "../../../utils/purgeCache";
import { moveFileInIndex } from "../../../utils/indexManager.js";
import { getDatabase } from '../../../utils/databaseAdapter.js';
import { sanitizeUploadFolder } from "../../../upload/uploadTools.js";
import { cleanPersistedMetadataInPlace } from "../../../utils/metadata/metadataSecurity.js";
import { buildFileMetadataForManagement } from "../../../utils/metadata/metadataView.js";

// CORS 跨域响应头
const corsHeaders = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, DELETE, PUT, PATCH, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    'Access-Control-Max-Age': '86400',
};

export async function onRequest(context) {
    const { request, env, params, waitUntil } = context;

    // OPTIONS 预检请求
    if (request.method === 'OPTIONS') {
        return new Response(null, {
            status: 204,
            headers: corsHeaders,
        });
    }

    // 仅允许 POST 方法
    if (request.method !== 'POST') {
        return new Response(JSON.stringify({
            success: false,
            message: 'Method not allowed. Use POST.',
        }), {
            status: 405,
            headers: { 'Content-Type': 'application/json', ...corsHeaders },
        });
    }

    try {
        // 从 params.path 解析 fileId（需要 decodeURIComponent 处理中文等特殊字符）
        const fileId = decodeURIComponent(params.path).split(',').join('/');

        if (!fileId) {
            return new Response(JSON.stringify({
                success: false,
                message: 'File ID is required.',
            }), {
                status: 400,
                headers: { 'Content-Type': 'application/json', ...corsHeaders },
            });
        }

        // 解析请求体
        let body;
        try {
            body = await request.json();
        } catch (e) {
            return new Response(JSON.stringify({
                success: false,
                message: 'Invalid request body. Expected JSON.',
            }), {
                status: 400,
                headers: { 'Content-Type': 'application/json', ...corsHeaders },
            });
        }

        // 验证请求体中包含 newFileId
        if (!body || typeof body.newFileId !== 'string' || !body.newFileId.trim()) {
            return new Response(JSON.stringify({
                success: false,
                message: 'newFileId is required and must be a non-empty string.',
            }), {
                status: 400,
                headers: { 'Content-Type': 'application/json', ...corsHeaders },
            });
        }

        // 路径安全处理
        const newFileId = sanitizeUploadFolder(body.newFileId.trim());

        const url = new URL(request.url);
        const db = getDatabase(env);

        // 获取当前文件数据
        const fileData = await db.getWithMetadata(fileId);

        if (!fileData || !fileData.metadata) {
            return new Response(JSON.stringify({
                success: false,
                message: 'File not found.',
            }), {
                status: 404,
                headers: { 'Content-Type': 'application/json', ...corsHeaders },
            });
        }

        if (fileData.metadata.Channel === 'S3' || fileData.metadata.Channel === 'WebDAV') {
            return new Response(JSON.stringify({
                success: false,
                message: 'This storage backend is no longer available.',
            }), {
                status: 410,
                headers: { 'Content-Type': 'application/json', ...corsHeaders },
            });
        }

        // 检查目标 File_ID 是否已存在（重复性检测）
        const existingFile = await db.getWithMetadata(newFileId);
        if (existingFile && existingFile.value !== null) {
            return new Response(JSON.stringify({
                success: false,
                message: '目标文件名已存在',
            }), {
                status: 409,
                headers: { 'Content-Type': 'application/json', ...corsHeaders },
            });
        }

        // 执行文件迁移
        const metadata = { ...fileData.metadata };
        let copiedR2 = false;

        // 如果是 R2 渠道的图片，需要移动 R2 中对应的图片
        if (metadata?.Channel === 'CloudflareR2') {
            const R2DataBase = env.img_r2;

            // 获取原文件内容
            const object = await R2DataBase.get(fileId);
            if (!object) {
                throw new Error('R2 Object Not Found');
            }

            // 复制到新位置
            const copied = await putSizedStream(R2DataBase, newFileId, object.body, object.size, { onlyIf: { etagDoesNotMatch: '*' }, httpMetadata: object.httpMetadata });
            if (copied === null) throw new Error('Target object already exists');
            copiedR2 = true;
        }

        // 旧版 Telegram 渠道和 Telegraph 渠道不支持重命名
        if (metadata?.Channel === 'Telegram' || metadata?.Channel === undefined) {
            return new Response(JSON.stringify({
                success: false,
                message: '旧版 Telegram/Telegraph 渠道不支持重命名',
            }), {
                status: 400,
                headers: { 'Content-Type': 'application/json', ...corsHeaders },
            });
        }

        // 更新文件夹信息，根目录为空，否则为 aaa/123/ 的格式
        const DirectoryPath = newFileId.split('/').slice(0, -1).join('/') === '' ? '' : newFileId.split('/').slice(0, -1).join('/') + '/';
        metadata.Directory = DirectoryPath;
        cleanPersistedMetadataInPlace(metadata);

        let rejectedUpdate = false;
        try {
            if (env.img_d1?.prepare) {
                const renamed = await env.img_d1.prepare(`UPDATE files SET id = ?, metadata = ?, directory = ?
                    WHERE id = ? AND json(metadata) = json(?) AND moderation_status = 'active' RETURNING metadata`)
                    .bind(newFileId, JSON.stringify(metadata), DirectoryPath, fileId, JSON.stringify(fileData.metadata)).first();
                if (!renamed) {
                    rejectedUpdate = true;
                    throw new Error('File state changed; reload before retrying');
                }
            } else {
                await db.put(newFileId, fileData.value, { metadata });
                await db.delete(fileId);
            }
        } catch (error) {
            if (copiedR2 && (rejectedUpdate || /constraint failed/i.test(error.message))) {
                const target = await env.img_d1.prepare('SELECT id FROM files WHERE id = ?').bind(newFileId).first();
                if (!target) await env.img_r2.delete(newFileId);
            }
            throw error;
        }
        if (copiedR2) await env.img_r2.delete(fileId);
        if (env.img_d1?.prepare && env.img_url?.delete) await env.img_url.delete(fileId);

        // 清除 CDN 缓存
        const cdnUrl = `https://${url.hostname}/file/${fileId}`;
        await purgeCFCache(env, cdnUrl);

        // 清除 api/randomFileList 等 API 缓存
        const normalizedFolder = fileId.split('/').slice(0, -1).join('/');
        const normalizedDist = newFileId.split('/').slice(0, -1).join('/');
        await purgeRandomFileListCache(url.origin, normalizedFolder, normalizedDist);
        await purgePublicFileListCache(url.origin, normalizedFolder, normalizedDist);

        // 更新索引
        waitUntil(moveFileInIndex(context, fileId, newFileId));

        return new Response(JSON.stringify({
            success: true,
            newFileId,
            metadata: await buildFileMetadataForManagement(db, env, metadata),
        }), {
            status: 200,
            headers: { 'Content-Type': 'application/json', ...corsHeaders },
        });

    } catch (error) {
        console.error('Error renaming file:', error);
        const albumConflict = /FOREIGN KEY constraint/i.test(error.message);
        return new Response(JSON.stringify({
            success: false,
            message: albumConflict ? 'File belongs to an album; remove it from the album before renaming or moving' : error.message || 'Internal server error.',
        }), {
            status: albumConflict || /File state changed/.test(error.message) ? 409 : 500,
            headers: { 'Content-Type': 'application/json', ...corsHeaders },
        });
    }
}
