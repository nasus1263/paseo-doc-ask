import { type ImageType, imageProblem, parseDataUrl, type PastedImage } from "../../shared/image-limits";

/**
 * Images pasted into a text field: there is no button to add one, pasting (Ctrl+V) an image
 * attaches it. Each is read in the page and sent along with the question or note it belongs to;
 * the background stores it on the daemon.
 */

/** A pasted image and the URL its thumbnail shows. */
export interface Attached {
  image: PastedImage;
  url: string;
}

/** The image files of a paste; empty for a paste of text. */
export function pastedFiles(event: ClipboardEvent): File[] {
  return [...(event.clipboardData?.items ?? [])]
    .filter((item) => item.kind === "file" && item.type.startsWith("image/"))
    .map((item) => item.getAsFile())
    .filter((file): file is File => file !== null);
}

/** Reads `file` to attach it after `count` others; a string is why it cannot be. */
export function readPasted(file: File, count: number): Promise<Attached | string> {
  const problem = imageProblem(file.type, file.size, count);
  if (problem) return Promise.resolve(problem);
  return new Promise((resolve) => {
    const reader = new FileReader();
    reader.onload = () => {
      const url = typeof reader.result === "string" ? reader.result : "";
      const parsed = parseDataUrl(url);
      resolve(parsed ? { image: { data: parsed.data, mimeType: file.type as ImageType }, url } : "이미지를 읽지 못했습니다.");
    };
    reader.onerror = () => resolve("이미지를 읽지 못했습니다.");
    reader.readAsDataURL(file);
  });
}
