import type { AskMode } from "../../shared/explain";
import type { PastedImage } from "../../shared/image-limits";
import type { Footnote } from "../../shared/markdown";
import type { PermissionPrompt } from "../../shared/permission";
import type { UrlRule } from "./background/resolve";

export type { PastedImage, UrlRule };

/** The workspace setting that picks one per page. */
export const AUTO = "auto";

/** Messages between the content script, the side panel, and the background worker. */

export type { AskMode };

/** An element with an id that a selection touches: inside it, or around it (`ancestor`). */
export interface ElementRef {
  id: string;
  tag: string;
  ancestor: boolean;
}

/** A passage selected on a web page, with what the explainer and the footnote anchor need. */
export interface PageSelection {
  /** The page, without its #fragment. */
  url: string;
  title: string;
  /** The page's text as the content script models it; anchors count occurrences in it. */
  pageText: string;
  from: number;
  to: number;
  /** The selection as the reader sees it, sent to the explainer. */
  selected: string;
  /** The page text sent to the explainer, cut around the selection when long. */
  document: string;
  elements: ElementRef[];
}

/** What the side panel's message area shows, as in the plugin's notes panel. */
export interface Message {
  kind: "pending" | "saved" | "failed" | "note";
  title: string;
  status: string;
  answer: string | null;
  /** With a footnote label, the panel shows that footnote's current content instead of `answer`. */
  note?: string;
  /** The explain request a pending message waits for, so it can be canceled. */
  requestId?: string;
}

/**
 * A passage whose answer is still being written, painted from the moment it is asked: on the
 * page (`from`/`to` in its text) or, for a follow-up, in footnote `label` (by its text).
 */
export interface Asking {
  id: number;
  text: string;
  label?: string;
  from?: number;
  to?: number;
}

/** Content script → background. */
export type ContentRequest =
  | { type: "page.open"; url: string }
  | { type: "ask"; selection: PageSelection; mode: AskMode; question?: string; images?: PastedImage[] }
  /** `excluded`: the note is held back from the next question on the page. */
  | { type: "comment"; selection: PageSelection; comment: string; excluded: boolean; images?: PastedImage[] }
  /** Rewrites 지시 `label`; it counts as unsent again. `images` are added to those it has. */
  | { type: "comment.edit"; url: string; label: string; comment: string; excluded: boolean; images?: PastedImage[] }
  | { type: "note.open"; url: string; label: string }
  | { type: "note.exclude"; url: string; label: string }
  | { type: "note.delete"; url: string; label: string };

/** Background → content script. */
export type ContentEvent =
  | { type: "notes"; url: string; notes: Footnote[] }
  | { type: "asking"; url: string; asking: Asking[] }
  | { type: "reveal"; label: string }
  | { type: "url.changed" };

export interface Workspace {
  id: string;
  name: string;
  directory: string;
}

export type ConnectionStatus = "unset" | "connecting" | "connected" | "disconnected" | "error";

/** Everything the side panel draws, pushed by the background on every change. */
export interface PanelState {
  connection: { status: ConnectionStatus; error: string | null };
  settings: { url: string; hasPassword: boolean };
  /** This extension's origin, which the daemon must allow (`daemon.cors.allowedOrigins`). */
  origin: string;
  /** Whether a connection ever succeeded; until then the panel explains the origin setup. */
  everConnected: boolean;
  workspaces: Workspace[];
  /** A workspace id, or `AUTO`. */
  workspaceId: string;
  rules: UrlRule[];
  /** The workspace the active page's questions go to, and why. */
  resolved: { id: string | null; name: string; reason: string } | null;
  /** The active tab's page, when it is a web page. */
  page: { url: string; title: string } | null;
  /** The page's footnote file; null while loading. */
  notesText: string | null;
  message: Message | null;
  /** The page's passages whose answers are being written. */
  asking: Asking[];
  permissions: PermissionPrompt[];
  /** The latest result of a request that no longer owns the message area. */
  toast: { id: number; text: string } | null;
}

/** Side panel → background. */
export type PanelRequest =
  | { type: "settings.save"; url: string; password: string | null }
  | { type: "workspaces.refresh" }
  | { type: "workspace.select"; id: string }
  | { type: "rules.save"; rules: UrlRule[] }
  | { type: "reset" }
  | { type: "note.open"; label: string }
  | {
      type: "note.ask";
      label: string;
      selected: string;
      mode: AskMode;
      question?: string;
      whole?: boolean;
      images?: PastedImage[];
    }
  | { type: "note.delete"; label: string }
  | { type: "note.exclude"; label: string }
  | { type: "note.sent"; label: string }
  | { type: "message.close" }
  /** Cancels the explain request `requestId`; its call fails and nothing is saved. */
  | { type: "request.cancel"; requestId: string }
  /** Opens a folder in the file manager, or an HTML file in the default browser, on the daemon's machine. */
  | { type: "path.open"; path: string }
  | { type: "permission"; id: string; allow: boolean };
