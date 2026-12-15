"use client";

import { useAction, useMutation } from "convex/react";
import { api } from "@backend/convex/_generated/api";
import { uploadMedia } from "@/lib/upload";

/** Uploads a post image or video (Cloudinary when set up, else Convex storage) and returns its media id. */
export function useMediaUpload() {
  const ticket = useAction(api.mediaNode.uploadTicket);
  const registerCloud = useAction(api.mediaNode.registerBrowserUpload);
  const uploadUrl = useMutation(api.social.generateUploadUrl);
  const registerStored = useMutation(api.social.registerUpload);
  return (file: File, onProgress: (pct: number) => void, failed?: string) =>
    uploadMedia(file, { ticket, registerCloud, uploadUrl: () => uploadUrl({}), registerStored }, onProgress, failed);
}
