import { uploadGallery } from '../../../utils/charinfoUploadRoutes.js';

export function onRequestPost(context) {
    return uploadGallery(context, true);
}
