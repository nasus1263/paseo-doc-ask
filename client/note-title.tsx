import { Icon } from "@getpaseo/plugin/client/ui";
import { type ReactNode, useEffect, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { type NoteKind, splitTitle } from "../shared/markdown";
import { Tooltip } from "./controls";
import type { Theme } from "./doc-ask-panel";

/** The icon standing for each kind of footnote unit in place of its word. */
const KIND_ICON: Record<NoteKind, string> = {
  설명: "Lightbulb",
  질문: "CircleHelp",
  시각화: "Shapes",
  주석: "PenLine",
  지시: "PenLine",
};

/** What each kind's icon means, shown on hover. */
const KIND_LABEL: Record<NoteKind, string> = {
  설명: "설명: AI가 선택한 구절을 설명한 답",
  질문: "질문: AI가 질문에 답한 내용",
  시각화: "시각화: AI가 시각 자료로 설명한 답",
  주석: "지시: AI에게 전할 내 지시",
  지시: "지시: AI에게 전할 내 지시",
};

const TITLE_LINE_HEIGHT = 19;
/** Lines an expandable title shows until the reader asks for the rest. */
const COLLAPSED_LINES = 2;

/**
 * A footnote unit's title: the kind's icon, then the subject. An `expandable` title longer than
 * two lines, such as a long question, shows two lines and a 더보기 that unfolds the rest.
 */
export function NoteTitle({
  kind,
  subject,
  theme,
  bold = true,
  lines,
  expandable = false,
}: {
  kind: NoteKind;
  subject: string;
  theme: Theme;
  bold?: boolean;
  lines?: number;
  expandable?: boolean;
}) {
  const [expanded, setExpanded] = useState(false);
  const [overflows, setOverflows] = useState(false);
  useEffect(() => setExpanded(false), [subject]);
  const textStyle = {
    color: theme.colors.foreground,
    fontSize: 13,
    lineHeight: TITLE_LINE_HEIGHT,
    fontWeight: bold ? ("600" as const) : ("400" as const),
  };
  return (
    <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 6 }}>
      <Tooltip label={KIND_LABEL[kind]} theme={theme} align="left">
        {(hover) => (
          // A plain view, not a pressable, so a click still reaches the row around it.
          <View
            accessibilityLabel={kind}
            {...({ onPointerEnter: hover.onHoverIn, onPointerLeave: hover.onHoverOut } as object)}
            style={{ paddingTop: 2 }}
          >
            <Icon name={KIND_ICON[kind]} size={14} color={theme.colors.foregroundMuted} />
          </View>
        )}
      </Tooltip>
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text numberOfLines={expandable && !expanded ? COLLAPSED_LINES : lines} style={textStyle}>
          {subject}
        </Text>
        {expandable ? (
          // The whole subject, unseen, measured to tell whether two lines cut it.
          <Text
            aria-hidden
            style={[textStyle, { position: "absolute", left: 0, right: 0, top: 0, opacity: 0, pointerEvents: "none" }]}
            onLayout={(event) => setOverflows(event.nativeEvent.layout.height > COLLAPSED_LINES * TITLE_LINE_HEIGHT + 1)}
          >
            {subject}
          </Text>
        ) : null}
        {expandable && overflows ? (
          <Pressable accessibilityRole="button" onPress={() => setExpanded((open) => !open)} style={{ alignSelf: "flex-start" }}>
            <Text style={{ color: theme.colors.accent, fontSize: 12, lineHeight: 18 }}>{expanded ? "접기" : "더보기"}</Text>
          </Pressable>
        ) : null}
      </View>
    </View>
  );
}

/**
 * A footnote unit with its bold `kind: subject` title line drawn as a `NoteTitle`, and its body
 * drawn by `children`. A unit without such a title is drawn by `children` whole. With
 * `onPressTitle`, the title is a link labeled `titleHint`.
 */
export function TitledUnit({
  unit,
  theme,
  children,
  onPressTitle,
  titleHint,
  onTitleHover,
  trailing,
}: {
  unit: string;
  theme: Theme;
  children: (body: string) => ReactNode;
  onPressTitle?: () => void;
  titleHint?: string;
  /** Told when the pointer enters or leaves a pressable title, for a floating parent that must stay open. */
  onTitleHover?: (over: boolean) => void;
  /** Drawn at the right end of the title line, such as buttons; above the unit when it has no title. */
  trailing?: ReactNode;
}) {
  const titled = splitTitle(unit);
  if (!titled) {
    return trailing ? (
      <View style={{ gap: 6 }}>
        <View style={{ flexDirection: "row", justifyContent: "flex-end" }}>{trailing}</View>
        {children(unit)}
      </View>
    ) : (
      <>{children(unit)}</>
    );
  }
  const title = <NoteTitle kind={titled.kind} subject={titled.subject} theme={theme} expandable />;
  const line = onPressTitle ? (
    <Pressable
      accessibilityRole="link"
      accessibilityLabel={titleHint}
      onPress={onPressTitle}
      onHoverIn={() => onTitleHover?.(true)}
      onHoverOut={() => onTitleHover?.(false)}
    >
      {title}
    </Pressable>
  ) : (
    title
  );
  return (
    <View style={{ gap: 6 }}>
      {trailing ? (
        <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 4 }}>
          <View style={{ flex: 1, minWidth: 0, paddingTop: 4 }}>{line}</View>
          <View style={{ flexDirection: "row", alignItems: "center" }}>{trailing}</View>
        </View>
      ) : (
        line
      )}
      {titled.body.trim() ? children(titled.body) : null}
    </View>
  );
}
