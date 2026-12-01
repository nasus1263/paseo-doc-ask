/**
 * The absolute local path a clicked link target or inline code span in an answer names, as the
 * plugin's notes panel opens them (`client/links.ts`): `C:\a\b`, `C:/a/b`, `/home/a`, `~/a`,
 * or a `file:` URL. Null for web URLs, anchors, relative paths and code that is not a path.
 */
export function localPathOf(raw: string, kind: "link" | "code"): string | null {
  let value = raw.trim();
  if (kind === "code" && (!/[\\/]/.test(value) || /[\s(){}=;,$*"<>|]/.test(value))) return null;
  if (/^file:\/\//i.test(value)) {
    try {
      value = decodeURIComponent(value.slice("file://".length));
    } catch {
      return null;
    }
    if (/^\/[A-Za-z]:/.test(value)) value = value.slice(1);
  }
  value = value.replace(/[?#].*$/, "").replace(/:\d+(-\d+)?$/, "");
  const absolute = /^[A-Za-z]:[\\/]/.test(value) || value.startsWith("/") || /^~([\\/]|$)/.test(value);
  if (!absolute) return null;
  return value.replace(/\\/g, "/").replace(/(.)\/+$/, "$1");
}
