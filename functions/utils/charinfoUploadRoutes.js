import { authorizeUploadRequest, authorizeWebsiteUpload, uploadBody, uploadError, uploadFailure, uploadJson } from './charinfoUploadAuth.js';
import { prepareUploadOperation, commitUploadOperation, readUploadGallery, cancelUploadOperation, stageUploadOperationFile } from './charinfoUploadOperations.js';

// The route, never a client-supplied field, chooses the authentication mode.
export async function uploadGallery(context, website = false) {
    try {
        const body = await uploadBody(context.request);
        const common = website ? ['action', 'requestId'] : ['action', 'connectionId', 'sessionId', 'requestId'];
        const fields = { prepare: [...common, 'albumId', 'characterName', 'files', 'order'],
            read: [...common, 'albumId', 'characterName'], commit: common, cancel: common }[body.action];
        if (!Array.isArray(fields) || Object.keys(body).some(key => !fields.includes(key))) throw uploadError('BAD_REQUEST');
        if (typeof body.requestId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(body.requestId)) throw uploadError('BAD_REQUEST');
        const authorize = website ? () => authorizeWebsiteUpload(context) : () => authorizeUploadRequest(context, body.connectionId, body.sessionId);
        const identity = await authorize();
        const manifest = { requestId: body.requestId, albumId: body.albumId, characterName: body.characterName, files: body.files, order: body.order };
        const options = { env: context.env, identity, body: manifest, requestId: body.requestId,
            albumId: body.albumId, characterName: body.characterName, requestUrl: context.request.url, authorize };
        let result;
        if (body.action === 'prepare') result = await prepareUploadOperation(options);
        else if (body.action === 'commit') result = await commitUploadOperation(options);
        else if (body.action === 'read') result = await readUploadGallery(options);
        else if (body.action === 'cancel') result = await cancelUploadOperation(options);
        else throw uploadError('BAD_REQUEST');
        return uploadJson(result);
    } catch (error) { return uploadFailure(error); }
}

export async function uploadFile(context, website = false) {
    try {
        const params = new URL(context.request.url).searchParams;
        const keys = website ? ['request_id', 'upload_id'] : ['connection_id', 'request_id', 'upload_id'];
        if ([...params.keys()].some(key => !keys.includes(key)) || keys.some(key => params.getAll(key).length !== 1)) throw uploadError('BAD_REQUEST');
        const requestId = params.get('request_id');
        const uploadId = params.get('upload_id');
        if (![requestId, uploadId].every(id => typeof id === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(id))) throw uploadError('BAD_REQUEST');
        const authorize = website ? () => authorizeWebsiteUpload(context)
            : () => authorizeUploadRequest(context, params.get('connection_id'), context.request.headers.get('X-CharInfo-Session'));
        const identity = await authorize();
        const length = Number(context.request.headers.get('Content-Length') || 0);
        const file = { type: context.request.headers.get('Content-Type') || '', size: length || undefined,
            stream: () => context.request.body };
        return uploadJson(await stageUploadOperationFile({ env: context.env, identity, requestId, uploadId, file, authorize }));
    } catch (error) { return uploadFailure(error); }
}
