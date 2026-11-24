import { useRpc } from "@getpaseo/plugin/client";
import { Icon, useToast } from "@getpaseo/plugin/client/ui";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Image, Pressable, View } from "react-native";
import { imageProblem, type ImageType, parseDataUrl } from "../shared/image-limits";
import { imageLoadRpc, imageSaveRpc } from "../shared/images";
import type { Theme } from "./doc-ask-panel";

/**
 * Images pasted into a text field. There is no button to add one: pasting (Ctrl+V) an image
 * attaches it, as many as allowed, and each shows as a thumbnail with a button that removes it.
 * A pasted image is stored on the daemon at once; requests carry its id.
 */

// This plugin typechecks without the DOM library. Declare only what pasting uses.
interface PastedItem {
  kind: string;
  type: string;
  getAsFile(): File | null;
}
interface PasteEvent {
  clipboardData: { items: ArrayLike<PastedItem> } | null;
  preventDefault(): void;
  stopPropagation(): void;
}
interface PasteTarget {
  addEventListener(type: "paste", listener: (event: PasteEvent) => void): void;
  removeEventListener(type: "paste", listener: (event: PasteEvent) => void): void;
}

export interface AttachedImage {
  key: number;
  /** A `data:` URL to show; null while a stored one loads. */
  url: string | null;
  /** The stored image; null while it uploads. */
  id: string | null;
}

let nextKey = 0;

/**
 * The images of one box: `initial` (stored ids) to start with, reset when `reset` changes.
 * `onChange` hears the stored ids after every change.
 */
export function useImageAttachments(initial: readonly string[] | undefined, reset: unknown, onChange?: (ids: string[]) => void) {
  const save = useRpc(imageSaveRpc);
  const load = useRpc(imageLoadRpc);
  const toast = useToast();
  const [images, setImages] = useState<AttachedImage[]>([]);
  const imagesRef = useRef(images);
  imagesRef.current = images;
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  const update = useCallback((change: (list: AttachedImage[]) => AttachedImage[]) => {
    const next = change(imagesRef.current);
    imagesRef.current = next;
    setImages(next);
    onChangeRef.current?.(next.flatMap((image) => (image.id ? [image.id] : [])));
  }, []);

  useEffect(() => {
    const start = (initial ?? []).map((id) => ({ key: ++nextKey, url: null, id }));
    update(() => start);
    let live = true;
    for (const image of start) {
      load({ id: image.id })
        .then(({ url }) => {
          if (live) update((list) => list.map((item) => (item.key === image.key ? { ...item, url } : item)));
        })
        .catch((cause: unknown) => console.error("[doc-ask] Could not load an attached image", cause));
    }
    return () => {
      live = false;
    };
    // `initial` is read once per box; `reset` names the box.
  }, [reset]);

  const add = useCallback(
    (file: File) => {
      const problem = imageProblem(file.type, file.size, imagesRef.current.length);
      if (problem) {
        toast.error(problem);
        return;
      }
      const key = ++nextKey;
      update((list) => [...list, { key, url: null, id: null }]);
      const reader = new FileReader();
      reader.onload = () => {
        const url = typeof reader.result === "string" ? reader.result : null;
        const parsed = url ? parseDataUrl(url) : null;
        if (!url || !parsed) {
          update((list) => list.filter((item) => item.key !== key));
          toast.error("이미지를 읽지 못했습니다.");
          return;
        }
        update((list) => list.map((item) => (item.key === key ? { ...item, url } : item)));
        save({ data: parsed.data, mimeType: file.type as ImageType })
          .then(({ id }) => update((list) => list.map((item) => (item.key === key ? { ...item, id } : item))))
          .catch((cause: unknown) => {
            update((list) => list.filter((item) => item.key !== key));
            toast.error(`이미지를 첨부하지 못했습니다: ${cause instanceof Error ? cause.message : String(cause)}`);
          });
      };
      reader.onerror = () => {
        update((list) => list.filter((item) => item.key !== key));
        toast.error("이미지를 읽지 못했습니다.");
      };
      reader.readAsDataURL(file);
    },
    [save, toast, update],
  );

  const remove = useCallback((key: number) => update((list) => list.filter((item) => item.key !== key)), [update]);

  /** Attaches the images pasted into `element`; other pastes go on as usual. */
  const listen = useCallback(
    (element: unknown) => {
      const target = element as PasteTarget | null;
      if (!target || typeof target.addEventListener !== "function") return undefined;
      const onPaste = (event: PasteEvent) => {
        const files = Array.from(event.clipboardData?.items ?? [])
          .filter((item) => item.kind === "file" && item.type.startsWith("image/"))
          .map((item) => item.getAsFile())
          .filter((file): file is File => file !== null);
        if (files.length === 0) return;
        // Paseo's own composer must not take the image too.
        event.preventDefault();
        event.stopPropagation();
        for (const file of files) add(file);
      };
      target.addEventListener("paste", onPaste);
      return () => target.removeEventListener("paste", onPaste);
    },
    [add],
  );

  const ids = useMemo(() => images.flatMap((image) => (image.id ? [image.id] : [])), [images]);
  return { images, ids, uploading: images.some((image) => image.id === null), remove, listen };
}

/** The attached images as thumbnails, each with a button that removes it. */
export function ImageStrip({
  images,
  theme,
  onRemove,
}: {
  images: AttachedImage[];
  theme: Theme;
  onRemove: (key: number) => void;
}) {
  if (images.length === 0) return null;
  return (
    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
      {images.map((image, index) => (
        <View
          key={image.key}
          style={{
            width: 56,
            height: 56,
            borderRadius: 6,
            borderWidth: 1,
            borderColor: theme.colors.border,
            backgroundColor: theme.colors.surface2,
            overflow: "hidden",
            opacity: image.id ? 1 : 0.5,
          }}
        >
          {image.url ? (
            <Image source={{ uri: image.url }} style={{ width: "100%", height: "100%" }} resizeMode="cover" />
          ) : null}
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`첨부 이미지 ${index + 1} 삭제`}
            onPress={() => onRemove(image.key)}
            style={{
              position: "absolute",
              top: 2,
              right: 2,
              width: 18,
              height: 18,
              borderRadius: 9,
              alignItems: "center",
              justifyContent: "center",
              backgroundColor: "rgba(0,0,0,0.6)",
            }}
          >
            <Icon name="X" size={12} color="#ffffff" />
          </Pressable>
        </View>
      ))}
    </View>
  );
}
