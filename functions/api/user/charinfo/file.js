import { uploadFile } from '../../../utils/charinfoUploadRoutes.js';

export function onRequestPost(context) {
    return uploadFile(context, true);
}
