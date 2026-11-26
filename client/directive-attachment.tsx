import { type PluginComposer, type PluginComposerItemProps, useComposers } from "@getpaseo/plugin/client";
import { useEffect, useLayoutEffect, useReducer, useRef, useState, useSyncExternalStore } from "react";
import { Dimensions, Text, View, type ViewStyle } from "react-native";
import {
  directiveLabelsOf,
  directivesAttachment,
  directivesAttachmentType,
  directivesSource,
} from "../shared/chat";
import { chatAgentIds, existingChatController, onChatChange } from "./chat-controller";
import { chatAnnotationsEnabled, includeCommentsEnabled, onChatSettingsChange } from "./chat-toggle";
import { DIRECTIVE_LIST_WIDTH, DirectiveList } from "./directive-list";
import type { Theme } from "./doc-ask-panel";
import { composerPrompt, lastUserMessage } from "./host";
import {
  CHIP_PANEL_ID,
  type ChipHit,
  measurePanelFrame,
  type PanelFrame,
  type PillHover,
  type PillItem,
  watchAttachmentHover,
} from "./web";

/**
 * The reader's unsent instructions ride with their next message as one attachment chip in the
 * agent's composer, sent by Paseo as its own block after the message. The chip follows the
 * instructions and the "지시 포함" switch, and stays off a slash command.
 *
 * Paseo clears the composer's attachments when the message goes out, and also when the reader
 * takes the chip off; `settle` tells which. Instructions that went out are marked sent; taking
 * the chip off holds its instructions back, as switching each off in the list does, so the
 * "지시 포함" count drops and the chip does not come back with the next answer.
 */

interface Attached {
  id: string;
  labels: readonly string[];
  /** The latest user message when the chip went on, to compare against once it leaves. */
  baseline: Promise<string | null>;
  /** Whether a composer has shown the chip yet; until then its absence is only a stale read. */
  seen: boolean;
}

interface AgentState {
  attached: Attached | null;
  /** Deciding where a chip went, or marking its instructions sent: hold off a new chip. */
  settling: boolean;
  /** The composer's text at the last look. */
  prompt: string;
  /** The watcher that reconciles this agent's composer; one at a time. */
  owner: symbol | null;
}

/** The conversation one of this plugin's chips belongs to, while it is on. */
function agentOfChip(item: PillItem): string | null {
  if (item.resourceType !== directivesAttachmentType) return null;
  for (const [agentId, state] of states) if (state.attached?.id === item.id) return agentId;
  return null;
}

/** How long after a chip left with no text typed the timeline is read for the message it went with. */
const CHECK_DELAYS_MS = [300, 1000, 2500];
/** How long after a chip left the text is read again, once Paseo is done clearing the composer. */
const PROMPT_SETTLE_MS = 400;

const states = new Map<string, AgentState>();
const listeners = new Set<() => void>();

function stateOf(agentId: string): AgentState {
  let state = states.get(agentId);
  if (!state) states.set(agentId, (state = { attached: null, settling: false, prompt: "", owner: null }));
  return state;
}

function notify(): void {
  for (const listener of listeners) listener();
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Decides where chip `left` went, and marks its instructions sent, or held back when the reader
 * took it off. With text typed when it left, the text tells once Paseo is done clearing: gone
 * with it means sent, still there means taken off. With none, a new user message in the timeline
 * within a few seconds means it went out.
 */
async function settle(agentId: string, left: Attached, promptBefore: string): Promise<void> {
  const state = stateOf(agentId);
  state.settling = true;
  try {
    let sent = false;
    if (promptBefore.trim()) {
      // Paseo may clear the attachments a moment before the text when it sends.
      await sleep(PROMPT_SETTLE_MS);
      sent = !(composerPrompt(agentId) ?? "").trim();
    } else {
      const before = await left.baseline.catch(() => null);
      for (const delay of CHECK_DELAYS_MS) {
        await sleep(delay);
        const now = await lastUserMessage(agentId).catch(() => before);
        if (now !== before) {
          sent = true;
          break;
        }
      }
    }
    const controller = existingChatController(agentId);
    // Taken off: the instructions stay out of later messages too, until switched on again.
    if (sent) await controller?.markCommentsSent(left.labels);
    else await controller?.excludeComments(left.labels);
  } catch (cause) {
    console.error("[doc-ask] Could not settle the instructions chip", cause);
  } finally {
    state.settling = false;
    notify();
  }
}

/** Brings `agentId`'s composer in line with its unsent instructions. */
function reconcile(agentId: string, composer: PluginComposer): void {
  if (composer.context !== "agent") return;
  const state = stateOf(agentId);
  const ours = composer.attachments.filter((attachment) => attachment.sourceId === directivesSource.id);
  const promptBefore = state.prompt;
  state.prompt = composer.prompt;

  const attached = state.attached;
  if (attached) {
    const shown = ours.some((attachment) => attachment.item.id === attached.id);
    if (shown) attached.seen = true;
    else if (attached.seen) {
      state.attached = null;
      void settle(agentId, attached, promptBefore);
    }
  }
  if (state.settling) return;

  const pending =
    chatAnnotationsEnabled() && includeCommentsEnabled() && !composer.prompt.trimStart().startsWith("/")
      ? (existingChatController(agentId)?.outgoingComments() ?? null)
      : null;
  const wanted = pending ? directivesAttachment(pending) : null;

  // Chips the plugin takes off itself are not the reader's doing.
  if (state.attached && state.attached.id !== wanted?.id) state.attached = null;
  for (const attachment of ours) {
    if (attachment.item.id !== wanted?.id) composer.removeAttachment({ sourceId: directivesSource.id, itemId: attachment.item.id });
  }
  if (!wanted || !pending) return;
  if (!state.attached) {
    state.attached = {
      id: wanted.id,
      labels: pending.labels,
      baseline: lastUserMessage(agentId),
      seen: ours.some((attachment) => attachment.item.id === wanted.id),
    };
  }
  if (!ours.some((attachment) => attachment.item.id === wanted.id)) {
    composer.addAttachment({ sourceId: directivesSource.id, item: wanted });
  }
}

function subscribeAll(listener: () => void): () => void {
  listeners.add(listener);
  const stopChats = onChatChange(listener);
  const stopSettings = onChatSettingsChange(listener);
  return () => {
    listeners.delete(listener);
    stopChats();
    stopSettings();
  };
}

/** Keeps one agent's composer in line, wherever its tab is. */
function Watcher({ agentId }: { agentId: string }) {
  const composer = useComposers({ agentId })[0];
  const [tick, bump] = useReducer((n: number) => n + 1, 0);
  const me = useRef(Symbol(agentId)).current;
  useEffect(() => subscribeAll(bump), []);
  useEffect(() => {
    const state = stateOf(agentId);
    return () => {
      if (state.owner !== me) return;
      state.owner = null;
      // Another watcher of this agent takes over.
      notify();
    };
  }, [agentId, me]);
  useEffect(() => {
    const state = stateOf(agentId);
    state.owner ??= me;
    if (composer && state.owner === me) reconcile(agentId, composer);
  }, [agentId, composer, me, tick]);
  return null;
}

/**
 * A composer item that watches every conversation with drawn answers. Several composers may
 * show it at once; each agent is reconciled by the first watcher that claimed it.
 */
export function DirectiveAttachments({ theme }: PluginComposerItemProps) {
  const agentIds = useSyncExternalStore(onChatChange, chatAgentIds);
  return (
    <>
      {agentIds.map((agentId) => (
        <Watcher key={agentId} agentId={agentId} />
      ))}
      <ChipPanel theme={theme} />
    </>
  );
}

/** The composer items that could draw the chip panel; the first one does. */
let panelClaims: readonly symbol[] = [];
const panelClaimListeners = new Set<() => void>();
const subscribePanelClaims = (listener: () => void) => {
  panelClaimListeners.add(listener);
  return () => {
    panelClaimListeners.delete(listener);
  };
};
const setPanelClaims = (next: readonly symbol[]) => {
  panelClaims = next;
  for (const listener of panelClaimListeners) listener();
};

/** Gap between the chip and the panel above it. */
const CHIP_PANEL_GAP = 6;
/** Room above a chip under which the panel opens below it instead. */
const CHIP_PANEL_MIN_ROOM = 200;
/** Space kept between the panel and the edges of the area it shows in. */
const CHIP_PANEL_MARGIN = 8;

/**
 * While the pointer is on the instructions chip, or on this panel, the chip's instructions float
 * above it as a list: the same list as the "지시 포함" pill's popover. Paseo gives the chip no
 * tooltip or press of its own, so this follows the pointer on the page (web only).
 */
function ChipPanel({ theme }: { theme: Theme }) {
  const me = useRef(Symbol("chip-panel")).current;
  useEffect(() => {
    setPanelClaims([...panelClaims, me]);
    return () => setPanelClaims(panelClaims.filter((claim) => claim !== me));
  }, [me]);
  const owner = useSyncExternalStore(subscribePanelClaims, () => panelClaims[0] === me);
  // The conversation is fixed when the chip is hovered: switching an instruction replaces the chip.
  const [open, setOpen] = useState<{ hover: PillHover; agentId: string } | null>(null);
  useEffect(() => {
    if (!owner) return;
    const agentOf = ({ item, sentTo }: ChipHit) =>
      item.resourceType !== directivesAttachmentType ? null : (sentTo ?? agentOfChip(item));
    const stop = watchAttachmentHover(
      (chip) => agentOf(chip) !== null,
      (hover) => {
        const agentId = hover ? agentOf(hover.chip) : null;
        setOpen(hover && agentId ? { hover, agentId } : null);
      },
    );
    return () => {
      stop();
      setOpen(null);
    };
  }, [owner]);
  // The panel is drawn once out of sight to learn where a fixed box really lands and what part of
  // the window shows it (a transformed ancestor holds and clips it), then placed to show whole.
  const panel = useRef<View>(null);
  const [frame, setFrame] = useState<{ seq: number; frame: PanelFrame } | null>(null);
  const [height, setHeight] = useState(0);
  useLayoutEffect(() => {
    if (!open || frame?.seq === open.hover.seq) return;
    const { width, height: windowHeight } = Dimensions.get("window");
    const measured = measurePanelFrame(panel.current, { left: 0, top: 0 });
    // The panel mounts anew for each chip and reports its height again.
    setHeight(0);
    setFrame({
      seq: open.hover.seq,
      frame: measured ?? { offsetX: 0, offsetY: 0, bounds: { left: 0, top: 0, right: width, bottom: windowHeight } },
    });
  });
  if (!owner || !open) return null;
  const { rect, seq, chip } = open.hover;
  const sent = chip.sentTo ? { text: chip.item.text, labels: directiveLabelsOf(chip.item.url) } : undefined;
  const fitted = frame?.seq === seq ? frame.frame : null;
  const bounds = fitted?.bounds ?? { left: 0, top: 0, right: DIRECTIVE_LIST_WIDTH + 16, bottom: 0 };
  const width = Math.max(0, Math.min(DIRECTIVE_LIST_WIDTH, bounds.right - bounds.left - 2 * CHIP_PANEL_MARGIN));
  const left = Math.max(bounds.left + CHIP_PANEL_MARGIN, Math.min(rect.left, bounds.right - width - CHIP_PANEL_MARGIN));
  // Above the chip, as over the composer; below it when there is not room enough above.
  const roomAbove = rect.top - bounds.top - CHIP_PANEL_GAP - CHIP_PANEL_MARGIN;
  const roomBelow = bounds.bottom - rect.bottom - CHIP_PANEL_GAP - CHIP_PANEL_MARGIN;
  const below = roomAbove < Math.min(height, CHIP_PANEL_MIN_ROOM) && roomBelow > roomAbove;
  const maxHeight = Math.max(0, below ? roomBelow : roomAbove);
  const shown = Math.min(height, maxHeight);
  const top = below ? rect.bottom + CHIP_PANEL_GAP : rect.top - CHIP_PANEL_GAP - shown;
  const place = fitted
    ? { left: left - fitted.offsetX, top: top - fitted.offsetY, width, maxHeight, opacity: height > 0 ? 1 : 0 }
    : { left: 0, top: 0, width: DIRECTIVE_LIST_WIDTH, opacity: 0 };
  return (
    <View
      key={seq}
      ref={panel}
      testID={CHIP_PANEL_ID}
      onLayout={(event) => setHeight(event.nativeEvent.layout.height)}
      style={
        {
          position: "fixed",
          ...place,
          overflow: "hidden",
          zIndex: 1000,
          borderRadius: 8,
          borderWidth: 1,
          borderColor: theme.colors.border,
          backgroundColor: theme.colors.surface2,
          shadowColor: "#000",
          shadowOpacity: 0.2,
          shadowRadius: 12,
          shadowOffset: { width: 0, height: 4 },
        } as unknown as ViewStyle
      }
    >
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11, paddingHorizontal: 12, paddingTop: 8 }}>
        {sent ? "이 메시지에 실려 보낸 지시" : "다음 메시지에 실을 지시"}
      </Text>
      <DirectiveList key={seq} agentId={open.agentId} theme={theme} sent={sent} onJump={() => setOpen(null)} />
    </View>
  );
}
