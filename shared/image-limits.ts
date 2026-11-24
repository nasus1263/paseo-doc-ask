/**
 * What a pasted image may be, with no dependencies so the Chrome extension's content script can
 * check it without bundling the RPC schemas.
 */

/** The types the explainer's provider takes. */
export const IMAGE_TYPES = ["image/png", "image/jpeg", "image/gif", "image/webp"] as const;
export type ImageType = (typeof IMAGE_TYPES)[number];
/** The provider's limit for one image. */
export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
/** Images one question or instruction can carry. */
export const MAX_IMAGES = 10;

/** An image pasted in the Chrome extension, before the daemon stores it. */
export interface PastedImage {
  /** Base64, without a `data:` prefix. */
  data: string;
  mimeType: ImageType;
}

/** Whether `type` is one the explainer takes. */
export function isImageType(type: string): type is ImageType {
  return (IMAGE_TYPES as readonly string[]).includes(type);
}

/** Splits a `data:` URL into its type and base64 data; null when it is not a base64 one. */
export function parseDataUrl(url: string): { mimeType: string; data: string } | null {
  const match = /^data:([^;,]+);base64,(.*)$/s.exec(url);
  return match ? { mimeType: match[1], data: match[2] } : null;
}

/** Why a pasted image cannot be attached, or null when it can. */
export function imageProblem(mimeType: string, bytes: number, count: number): string | null {
  if (!isImageType(mimeType)) return "PNG, JPEG, GIF, WebP 이미지만 첨부할 수 있습니다.";
  if (bytes > MAX_IMAGE_BYTES) return "5MB보다 큰 이미지는 첨부할 수 없습니다.";
  if (count >= MAX_IMAGES) return `이미지는 ${MAX_IMAGES}개까지 첨부할 수 있습니다.`;
  return null;
}
