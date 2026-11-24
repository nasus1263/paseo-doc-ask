import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
import { IMAGE_TYPES, MAX_IMAGES } from "./image-limits";

/**
 * Images the reader pastes into a question or an instruction. They are kept on the daemon under
 * a name made of their hash, and requests and footnotes refer to them by that name.
 */

/** `<sha-256>.<ext>`, as the daemon names a stored image. */
export const imageIdSchema = z.string().regex(/^[0-9a-f]{64}\.(png|jpg|gif|webp)$/);
export const imageIdsSchema = z.array(imageIdSchema).max(MAX_IMAGES);

/** Stores an image (base64 without a `data:` prefix) and returns its id. */
export const imageSaveRpc = defineRpc({
  name: "doc-ask.images.save",
  input: z.object({ data: z.string().min(1), mimeType: z.enum(IMAGE_TYPES) }),
  output: z.object({ id: imageIdSchema }),
});

/** A stored image as a `data:` URL; null when it is gone. */
export const imageLoadRpc = defineRpc({
  name: "doc-ask.images.load",
  input: z.object({ id: imageIdSchema }),
  output: z.object({ url: z.string().nullable() }),
});
