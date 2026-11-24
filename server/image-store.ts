import type { RpcInput } from "@getpaseo/plugin";
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { extname, join } from "node:path";
import { MAX_IMAGE_BYTES } from "../shared/image-limits";
import { imageIdSchema, type imageLoadRpc, type imageSaveRpc } from "../shared/images";

/** Pasted images live in the plugin's own data directory, named by the hash of their bytes. */
function imagesDirectory(): string {
  const home = process.env.PASEO_HOME || join(homedir(), ".paseo");
  return join(home, "plugin-data", "paseo-doc-ask", "images");
}

const EXTENSIONS: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/gif": "gif",
  "image/webp": "webp",
};
const TYPES: Record<string, string> = { ".png": "image/png", ".jpg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp" };

export async function saveImage({ data, mimeType }: RpcInput<typeof imageSaveRpc>) {
  const bytes = Buffer.from(data, "base64");
  if (bytes.length === 0) throw new Error("이미지 데이터가 비어 있습니다.");
  if (bytes.length > MAX_IMAGE_BYTES) throw new Error("5MB보다 큰 이미지는 첨부할 수 없습니다.");
  const id = `${createHash("sha256").update(bytes).digest("hex")}.${EXTENSIONS[mimeType]}`;
  await mkdir(imagesDirectory(), { recursive: true });
  // Same bytes, same name: writing again changes nothing.
  await writeFile(join(imagesDirectory(), id), bytes);
  return { id };
}

/** A stored image as base64 and its type; null when it is gone or `id` is not one. */
export async function readStoredImage(id: string): Promise<{ data: string; mimeType: string } | null> {
  if (!imageIdSchema.safeParse(id).success) return null;
  try {
    const bytes = await readFile(join(imagesDirectory(), id));
    return { data: bytes.toString("base64"), mimeType: TYPES[extname(id)] };
  } catch {
    return null;
  }
}

export async function loadImage({ id }: RpcInput<typeof imageLoadRpc>) {
  const image = await readStoredImage(id);
  return { url: image ? `data:${image.mimeType};base64,${image.data}` : null };
}
