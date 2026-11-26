import type { PluginButtonContentProps } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { useEffect, useState, useSyncExternalStore } from "react";
import { Pressable, ScrollView, Text, View } from "react-native";
import { answerAge, type DirectiveEntry } from "../shared/chat";
import { useChatController } from "./chat-controller";
import { includeCommentsEnabled, onChatSettingsChange, setIncludeComments } from "./chat-toggle";
import { IconButton, type PressState } from "./controls";
import type { Theme } from "./doc-ask-panel";

/** Width of the instruction list where it floats: the composer chip's panel and the pill's popover. */
export const DIRECTIVE_LIST_WIDTH = 380;

/**
 * The reader's unsent instructions of one conversation, as they stood when the list opened: a
 * row switched off stays, so it can be switched on again. Each row's plane icon holds it back
 * from the next message or lets it go; pressing the row jumps to the instruction.
 *
 * With `sent`, the list shows the instructions an already sent message carried instead, with no
 * plane icons: they went out and can no longer be held back.
 */
export function DirectiveList({
  agentId,
  theme,
  sent: sentAttachment,
  onJump,
  onHoverChange,
}: {
  agentId: string;
  theme: Theme;
  /** A sent message's instructions attachment: its text and the labels its link names. */
  sent?: { text: string; labels: readonly string[] | null };
  /** Called after a row was pressed and its instruction shown. */
  onJump?: () => void;
  /** Told when the pointer enters or leaves a row's button, for a floating parent that must stay open. */
  onHoverChange?: (over: boolean) => void;
}) {
  const { controller, notes } = useChatController(agentId);
  const take = () =>
    sentAttachment ? controller.sentDirectiveEntries(sentAttachment.text, sentAttachment.labels) : controller.directiveEntries();
  // The rows are taken once, when the footnotes are known; switching a row only changes its icon.
  const [entries, setEntries] = useState<DirectiveEntry[] | null>(() => (controller.state.text === null ? null : take()));
  useEffect(() => {
    if (entries === null && controller.state.text !== null) setEntries(take());
  }, [controller, entries, notes]);
  const readOnly = sentAttachment !== undefined;
  const current = new Map(notes.map((note) => [note.label, note]));
  const muted = { color: theme.colors.foregroundMuted, fontSize: 12 };

  if (entries === null) return <Text style={[muted, { padding: 12 }]}>불러오는 중…</Text>;
  if (entries.length === 0) {
    return (
      <Text style={[muted, { padding: 12 }]}>
        {readOnly ? "이 메시지에 실린 지시를 찾지 못했습니다(지워졌을 수 있습니다)." : "보낼 지시가 없습니다."}
      </Text>
    );
  }
  return (
    // Shrinks with a floating parent that has less room than that.
    <ScrollView style={{ maxHeight: 320, flexShrink: 1 }} contentContainerStyle={{ paddingVertical: 4 }}>
      {entries.map((entry) => {
        const note = current.get(entry.label);
        const gone = !note;
        const sent = note?.meta.sent === true;
        const excluded = note?.meta.excluded === true;
        // A sent message's list is all sent; only a deletion since is worth telling there.
        const status = gone ? " · 삭제됨" : "";
        // A sent instruction is struck through instead of labelled.
        const struck = sent && !readOnly ? { textDecorationLine: "line-through" as const } : null;
        return (
          <Pressable
            key={entry.label}
            accessibilityRole="button"
            accessibilityLabel="이 지시로 이동"
            disabled={gone}
            onPress={() => {
              controller.openNote(entry.label);
              onJump?.();
            }}
            style={({ pressed, hovered }: PressState) => ({
              flexDirection: "row",
              alignItems: "flex-start",
              gap: 6,
              paddingHorizontal: 8,
              paddingVertical: 4,
              backgroundColor: pressed ? theme.colors.surface2 : hovered ? theme.colors.surface1 : "transparent",
              textAlign: "left",
            })}
          >
            {readOnly ? null : gone ? (
              <View style={{ width: 26, height: 26, alignItems: "center", justifyContent: "center" }}>
                <Icon name="X" size={15} color={theme.colors.foregroundMuted} />
              </View>
            ) : sent ? (
              <IconButton
                icon="Check"
                label="보냄. 누르면 보내지 않은 것으로 표시"
                theme={theme}
                align="left"
                color={theme.colors.foregroundMuted}
                onPress={() => controller.actions.toggleSent?.(entry.label)}
                onHoverChange={onHoverChange}
              />
            ) : (
              <IconButton
                icon={excluded ? "Ban" : "Send"}
                label={excluded ? "다음 메시지에서 제외됨. 누르면 포함" : "다음 메시지에 포함됨. 누르면 제외"}
                theme={theme}
                align="left"
                color={excluded ? theme.colors.foregroundMuted : theme.colors.accent}
                onPress={() => controller.actions.toggleExcluded?.(entry.label)}
                onHoverChange={onHoverChange}
              />
            )}
            <View style={{ flex: 1, minWidth: 0, paddingTop: 3 }}>
              <Text
                numberOfLines={2}
                style={{
                  color: gone || (!readOnly && (excluded || sent)) ? theme.colors.foregroundMuted : theme.colors.foreground,
                  fontSize: 13,
                  lineHeight: 18,
                  ...struck,
                }}
              >
                {entry.comment || "(구절만 가리킴)"}
              </Text>
              <Text numberOfLines={1} style={[muted, struck]}>
                [{answerAge(entry.turnsAgo)}] “{entry.quote.replace(/\s+/g, " ")}”{status}
              </Text>
            </View>
          </Pressable>
        );
      })}
    </ScrollView>
  );
}

/** The switch for sending instructions with the next message at all. */
function IncludeSwitch({ theme }: { theme: Theme }) {
  const on = useSyncExternalStore(onChatSettingsChange, includeCommentsEnabled);
  return (
    <Pressable
      accessibilityRole="switch"
      accessibilityState={{ checked: on }}
      accessibilityLabel="다음 메시지에 지시 포함"
      onPress={() => {
        setIncludeComments(!on).catch((cause: unknown) => console.error("[doc-ask] Could not save the comment switch", cause));
      }}
      style={({ hovered }: PressState) => ({
        flexDirection: "row",
        alignItems: "center",
        gap: 8,
        paddingHorizontal: 12,
        paddingVertical: 8,
        borderBottomWidth: 1,
        borderBottomColor: theme.colors.border,
        backgroundColor: hovered ? theme.colors.surface1 : "transparent",
      })}
    >
      <Icon name={on ? "MessageSquareQuote" : "MessageSquareOff"} size={15} color={on ? theme.colors.accent : theme.colors.foregroundMuted} />
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text style={{ color: theme.colors.foreground, fontSize: 13 }}>
          다음 메시지에 지시 포함: {on ? "켜짐" : "꺼짐"}
        </Text>
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11 }}>
          {on ? "아래에서 켜 둔 지시를 다음 메시지에 첨부합니다." : "지시를 보내지 않습니다."}
        </Text>
      </View>
    </Pressable>
  );
}

/** The "지시 포함 N" pill's popover: the switch, then the instructions. */
export function DirectivePopover(props: PluginButtonContentProps) {
  if (props.context !== "agent") return null;
  return (
    <View style={{ width: DIRECTIVE_LIST_WIDTH, maxWidth: "100%" }}>
      <IncludeSwitch theme={props.theme} />
      <DirectiveList agentId={props.agentId} theme={props.theme} onJump={props.close} />
    </View>
  );
}
