import type { PluginServerContext } from "@getpaseo/plugin/server";
import { listWorkspaceBookmarks } from "./server/bookmarks";
import { readChatNotes, writeChatNotes } from "./server/chat-notes";
import { readComments, writeComments } from "./server/comments";
import { commitFootnotes } from "./server/commit";
import { cancelExplain, createExplain, explainSession, resetContext, waitExplain } from "./server/explainer";
import { loadImage, saveImage } from "./server/image-store";
import { readImage } from "./server/images";
import { findFolders, openInSystem } from "./server/folders";
import { resolveLinks } from "./server/links";
import { permissionPrompts } from "./server/prompts";
import { followAnswer } from "./server/stream";
import { readTempNotes, writeTempNotes } from "./server/temp-notes";
import { readWebNotes, writeWebNotes } from "./server/web-notes";
import { openWebWorkspace } from "./server/web-workspace";
import {
  bookmarksRpc,
  commentsReadRpc,
  commentsWriteRpc,
  commitRpc,
  explainCancelRpc,
  explainWaitRpc,
  explainRpc,
  explainSessionRpc,
  explainStream,
  promptSettings,
  resetRpc,
} from "./shared/explain";
import { findFoldersRpc, openInSystemRpc, resolveLinksRpc } from "./shared/links";
import { chatNotesReadRpc, chatNotesWriteRpc, chatSettings, directivesSearchRpc } from "./shared/chat";
import { permissionPromptsStream, permissionRespondRpc } from "./shared/permission";
import { tempNotesReadRpc, tempNotesWriteRpc } from "./shared/temp-notes";
import { imageLoadRpc, imageSaveRpc } from "./shared/images";
import { imageReadRpc } from "./shared/visuals";
import { webNotesReadRpc, webNotesWriteRpc, webWorkspaceRpc } from "./shared/web";

/** Shortest time between two drafts of an answer sent to the app. */
const STREAM_INTERVAL_MS = 100;

export default function contribute(server: PluginServerContext) {
  server.registerSettings(chatSettings);
  const settings = server.registerSettings(promptSettings);
  const readExtraPrompt = async () => {
    const state = await settings.read();
    return state.status === "ready" ? state.values.extraPrompt : "";
  };
  server.handle(explainRpc, createExplain(readExtraPrompt));
  server.handle(explainStream, ({ requestId }, { push, signal }) => {
    // Sends at most one draft per interval; the finished answer arrives through explainRpc.
    let latest = "";
    let timer: ReturnType<typeof setTimeout> | undefined;
    const stop = followAnswer(requestId, (text) => {
      latest = text;
      timer ??= setTimeout(() => {
        timer = undefined;
        void push({ text: latest });
      }, STREAM_INTERVAL_MS);
    });
    signal.addEventListener(
      "abort",
      () => {
        stop();
        if (timer) clearTimeout(timer);
      },
      { once: true },
    );
  });
  server.handle(explainWaitRpc, waitExplain);
  server.handle(explainCancelRpc, cancelExplain);
  server.handle(explainSessionRpc, explainSession);
  server.handle(resetRpc, resetContext);
  server.handle(commitRpc, commitFootnotes);
  server.handle(commentsReadRpc, readComments);
  server.handle(commentsWriteRpc, writeComments);
  server.handle(bookmarksRpc, listWorkspaceBookmarks);
  server.handle(resolveLinksRpc, resolveLinks);
  server.handle(findFoldersRpc, findFolders);
  server.handle(openInSystemRpc, openInSystem);
  server.handle(chatNotesReadRpc, readChatNotes);
  server.handle(chatNotesWriteRpc, writeChatNotes);
  server.handle(directivesSearchRpc, () => ({ items: [] }));
  server.handle(imageReadRpc, readImage);
  server.handle(imageSaveRpc, saveImage);
  server.handle(imageLoadRpc, loadImage);
  server.handle(tempNotesReadRpc, readTempNotes);
  server.handle(tempNotesWriteRpc, writeTempNotes);
  server.handle(webNotesReadRpc, readWebNotes);
  server.handle(webNotesWriteRpc, writeWebNotes);
  server.handle(webWorkspaceRpc, openWebWorkspace);
  server.handle(permissionPromptsStream, (_input, { push, signal }) => {
    const stop = permissionPrompts.listen((prompts) => void push({ prompts }));
    signal.addEventListener("abort", stop, { once: true });
  });
  server.handle(permissionRespondRpc, ({ id, allow }) => ({ answered: permissionPrompts.respond(id, allow) }));
  return () => {};
}
