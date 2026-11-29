import type { PluginComposerItemProps } from "@getpaseo/plugin/client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Platform, View, type ViewStyle } from "react-native";
import { chatMarks, messageKey } from "../shared/chat";
import { keptLength } from "../shared/markdown";
import { type MessageSelection, useChatController } from "./chat-controller";
import { FootnoteTooltip, QuestionModal, type Theme } from "./doc-ask-panel";
import { SelectionComposer, useSelectionDraft } from "./selection-composer";
import {
  agentIdOf,
  decoratePreview,
  type FootnoteHover,
  onWindowMove,
  type PreviewDecorations,
  questionCardText,
  watchQuestionCard,
  windowBox,
} from "./web";

/**
 * Sits in each agent's composer, unseen, and follows the agent's pending question card (Paseo's
 * own markup, above the composer): selecting text in it opens the same box as in answers, for
 * 설명, 시각화 and 질문. Answers become footnotes of the agent's conversation, keyed by the card's
 * text; their passages are painted on the card, show on hover and open in the side panel on click.
 */
export function QuestionCardNotes({ theme }: PluginComposerItemProps) {
  const anchor = useRef<View>(null);
  const [card, setCard] = useState<{ element: unknown; agentId: string } | null>(null);
  useEffect(
    () =>
      watchQuestionCard(anchor.current, (element) => {
        const agentId = element ? agentIdOf(anchor.current) : null;
        setCard((current) =>
          current && current.element === element && current.agentId === agentId
            ? current
            : element && agentId
              ? { element, agentId }
              : null,
        );
      }),
    [],
  );
  if (Platform.OS !== "web") return null;
  return (
    <View ref={anchor} style={{ width: 0, height: 0 }}>
      {card ? <CardNotes key={card.agentId} card={card.element} agentId={card.agentId} theme={theme} /> : null}
    </View>
  );
}

/** Where the overlay over the card sits in the window. */
type Box = ReturnType<typeof windowBox>;

function CardNotes({ card, agentId, theme }: { card: unknown; agentId: string; theme: Theme }) {
  const { controller, notes } = useChatController(agentId);
  const [source, setSource] = useState(() => questionCardText(card));
  // The card's text changes as the reader moves between its questions.
  useEffect(() => watchQuestionCard(card, () => setSource(questionCardText(card))), [card]);
  const key = useMemo(() => messageKey(source), [source]);
  const marks = useMemo(() => chatMarks(source, key, notes).marks, [key, notes, source]);
  const container = useMemo(() => ({ current: card as View }), [card]);
  const tempTarget = useMemo(() => ({ file: `agent:${agentId}`, scope: key }), [agentId, key]);
  const { draft, close, focused, typed, attached } = useSelectionDraft(container, tempTarget);
  const [question, setQuestion] = useState<MessageSelection | null>(null);

  // Footnote tooltip; it stays open briefly after the pointer leaves the passage so the pointer
  // can move onto it.
  const [hover, setHover] = useState<FootnoteHover | null>(null);
  const overTip = useRef(false);
  const hideTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const onHover = useCallback((next: FootnoteHover | null) => {
    if (hideTimer.current) clearTimeout(hideTimer.current);
    if (next) setHover(next);
    else {
      hideTimer.current = setTimeout(() => {
        if (!overTip.current) setHover(null);
      }, 200);
    }
  }, []);
  const decorations = useRef<PreviewDecorations | null>(null);
  useEffect(() => {
    decorations.current = decoratePreview(card, card, onHover, (number) => controller.openNoteByNumber(number));
    return () => {
      decorations.current?.dispose();
      decorations.current = null;
      if (hideTimer.current) clearTimeout(hideTimer.current);
    };
  }, [card, controller, onHover]);
  useEffect(() => {
    decorations.current?.setMarks(marks);
  }, [marks]);
  useEffect(
    () => controller.registerRevealer(key, (number) => void decorations.current?.reveal(number)),
    [controller, key],
  );

  // The overlay follows the card while something is drawn over it.
  const [box, setBox] = useState<Box | null>(null);
  const open = draft !== null || hover !== null;
  useEffect(() => {
    if (!open) return;
    const measure = () => setBox(windowBox(card));
    measure();
    return onWindowMove(measure);
  }, [card, open]);
  if (!open || !box) return question ? questionModal() : null;

  const hoveredNote = hover ? notes.find((note) => note.number === hover.number) : undefined;
  const picked = (): MessageSelection | null =>
    draft ? { key, source, selected: draft.text, hint: keptLength(draft.prefix) } : null;
  const overlay = {
    position: "fixed",
    top: box.top,
    left: box.left,
    width: box.width,
    height: box.height,
    zIndex: 1000,
  } as unknown as ViewStyle;

  function questionModal() {
    return question ? (
      <QuestionModal
        selected={question.selected}
        theme={theme}
        onClose={() => setQuestion(null)}
        onSubmit={(asked) => {
          void controller.askMessage(question, "question", asked);
          setQuestion(null);
        }}
      />
    ) : null;
  }

  return (
    <>
      {/* Only the box and the tooltip take the pointer; the card below stays usable. */}
      <View style={overlay} pointerEvents="box-none">
        {draft ? (
          <SelectionComposer
            draft={draft}
            focused={focused}
            typed={typed}
            attached={attached}
            theme={theme}
            containerWidth={box.width}
            containerHeight={box.height}
            onClose={close}
            onAsk={(mode, text, images) => {
              const selection = picked();
              if (!selection) return;
              if (mode === "question" && !text) setQuestion(selection);
              else return controller.askMessage(selection, mode, text, images);
            }}
          />
        ) : null}
        {/* The selection box takes over the passage; its tooltip would cover the box. */}
        {hover && hoveredNote && !draft ? (
          <FootnoteTooltip
            hover={hover}
            note={hoveredNote}
            theme={theme}
            room={{ above: box.top + hover.height - hover.bottom, below: box.windowHeight - box.top - hover.top }}
            onOpen={() => {
              controller.openNoteByNumber(hoveredNote.number);
              overTip.current = false;
              setHover(null);
            }}
            onHoverChange={(over) => {
              overTip.current = over;
              if (!over) setHover(null);
            }}
          />
        ) : null}
      </View>
      {questionModal()}
    </>
  );
}
