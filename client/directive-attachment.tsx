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
import { chatAnnotationsEnabled, includeCommentsEnabled, onChatSettingsChange, setIncludeComments } from "./chat-toggle";
import { DIRECTIVE_LIST_WIDTH, DirectiveList } from "./directive-list";
import type { Theme } from "./doc-ask-panel";
import { composerPrompt, lastUserMessage } from "./host";
import {
  CHIP_PANEL_ID,
  type ChipHit,
  liftToReactRoot,
  type PillHover,
  type PillItem,
  watchAttachmentHover,
  watchChipRemoval,
} from "./web";

/**
 * The reader's unsent instructions ride with their next message as one attachment chip in the
 * agent's composer, sent by Paseo as its own block after the message. The chip follows the
 * instructions and the "지시 포함" switch, and stays off a slash command.
 *
 * Paseo clears the composer's attachments when the message goes out, and also when the reader
 * takes the chip off; `settle` tells which. Instructions that went out are marked sent; taking
 * the chip off turns the "지시 포함" switch off, so the pill says so and the chip does not come
 * back with the next answer.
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

/** Chips whose remove button the reader pressed: taken off, not sent. */
const takenOff = new Set<string>();

/**
 * Turns the "지시 포함" switch off the moment the reader presses an instructions chip's remove
 * button, instead of after `settle` has waited to see whether a message went out. Returns the
 * cleanup.
 */
export function installChipRemoval(): () => void {
  return watchChipRemoval((item) => {
    if (item.resourceType !== directivesAttachmentType) return;
    takenOff.add(item.id);
    setIncludeComments(false).catch((cause: unknown) => console.error("[doc-ask] Could not save the comment switch", cause));
  });
}

/**
 * Decides where chip `left` went, and marks its instructions sent, or held back when the reader
 * took it off. A press on its remove button settles it at once. With text typed when it left,
 * the text tells once Paseo is done clearing: gone with it means sent, still there means taken
 * off. With none, a new user message in the timeline within a few seconds means it went out.
 */
async function settle(agentId: string, left: Attached, promptBefore: string): Promise<void> {
  const state = stateOf(agentId);
  state.settling = true;
  try {
    let sent = false;
    if (takenOff.delete(left.id)) {
      // The switch went off with the press.
    } else if (promptBefore.trim()) {
      // Paseo may clear the attachments a moment before the text when it sends.
      await sleep(PROMPT_SETTLE_MS);
      sent = !(composerPrompt(agentId) ?? "").trim();
    } else {
      const before = await left.baseline.catch(() => null);
      for (const delay of CHECK_DELAYS_MS) {
        await sleep(delay);
        if (takenOff.delete(left.id)) break;
        const now = await lastUserMessage(agentId).catch(() => before);
        if (now !== before) {
          sent = true;
          break;
        }
      }
    }
    // Taken off: the "지시 포함" switch goes off, which the chip follows, until switched on again.
    if (sent) await existingChatController(agentId)?.markCommentsSent(left.labels);
    else await setIncludeComments(false);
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
  // Whether this watcher's tab shows. A layout effect, as in `ChipPanel`: Paseo freezes an
  // inactive tab (`<Freeze>`, a Suspense), which runs layout effect cleanups but not passive
  // ones. A frozen watcher no longer renders, so as owner it would leave the chip stale and miss
  // the message it went out with; it gives the agent up until its tab shows again.
  const visible = useRef(false);
  useEffect(() => subscribeAll(bump), []);
  useLayoutEffect(() => {
    const state = stateOf(agentId);
    visible.current = true;
    // Claim the agent if it is free, now that this tab shows.
    bump();
    return () => {
      visible.current = false;
      if (state.owner !== me) return;
      state.owner = null;
      // Another watcher of this agent takes over.
      notify();
    };
  }, [agentId, me]);
  useEffect(() => {
    if (!visible.current) return;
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

/**
 * The views that could draw the chip panel (composer items and drawn answers); the first one does.
 * Drawn answers claim it too: an archived agent's view has no composer, but its sent chips still
 * want the panel.
 */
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
 *
 * The panel's view is lifted to the app's root element (`liftToReactRoot`): inside the composer,
 * a transformed ancestor would hold a fixed box and clip it, and move it as it animates.
 */
export function ChipPanel({ theme }: { theme: Theme }) {
  const me = useRef(Symbol("chip-panel")).current;
  // Layout effects, not passive ones: Paseo freezes an inactive tab's chat (`<Freeze>`, a
  // Suspense), which runs their cleanups and runs them again when the tab shows. A frozen view
  // cannot draw, so it gives up the claim and stops watching until then.
  useLayoutEffect(() => {
    setPanelClaims([...panelClaims, me]);
    return () => setPanelClaims(panelClaims.filter((claim) => claim !== me));
  }, [me]);
  const owner = useSyncExternalStore(subscribePanelClaims, () => panelClaims[0] === me);
  // The conversation is fixed when the chip is hovered: switching an instruction replaces the chip.
  const [open, setOpen] = useState<{ hover: PillHover; agentId: string } | null>(null);
  useLayoutEffect(() => {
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
  // The view stays mounted while this item owns the panel, so it is lifted once and put back
  // before React removes its placeholder.
  const panel = useRef<View>(null);
  useLayoutEffect(() => (owner ? liftToReactRoot(panel.current) : undefined), [owner]);
  const [height, setHeight] = useState(0);
  if (!owner) return null;

  const hover = open?.hover;
  const sent =
    hover?.chip.sentTo ? { text: hover.chip.item.text, labels: directiveLabelsOf(hover.chip.item.url) } : undefined;
  let place: object = { display: "none" };
  if (hover) {
    const { rect } = hover;
    const { width: windowWidth, height: windowHeight } = Dimensions.get("window");
    const width = Math.max(0, Math.min(DIRECTIVE_LIST_WIDTH, windowWidth - 2 * CHIP_PANEL_MARGIN));
    const left = Math.max(CHIP_PANEL_MARGIN, Math.min(rect.left, windowWidth - width - CHIP_PANEL_MARGIN));
    // Above the chip, as over the composer; below it when there is not room enough above.
    const roomAbove = rect.top - CHIP_PANEL_GAP - CHIP_PANEL_MARGIN;
    const roomBelow = windowHeight - rect.bottom - CHIP_PANEL_GAP - CHIP_PANEL_MARGIN;
    const below = roomAbove < Math.min(height, CHIP_PANEL_MIN_ROOM) && roomBelow > roomAbove;
    const maxHeight = Math.max(0, below ? roomBelow : roomAbove);
    const top = below ? rect.bottom + CHIP_PANEL_GAP : rect.top - CHIP_PANEL_GAP - Math.min(height, maxHeight);
    place = { left, top, width, maxHeight, opacity: height > 0 ? 1 : 0 };
  }
  return (
    // The placeholder stays where React put it; only the panel inside is lifted.
    <View>
      <View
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
        {hover && open ? (
          <>
            <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11, paddingHorizontal: 12, paddingTop: 8 }}>
              {sent ? "이 메시지에 실려 보낸 지시" : "다음 메시지에 실을 지시"}
            </Text>
            <DirectiveList key={hover.seq} agentId={open.agentId} theme={theme} sent={sent} onJump={() => setOpen(null)} />
          </>
        ) : null}
      </View>
    </View>
  );
}
