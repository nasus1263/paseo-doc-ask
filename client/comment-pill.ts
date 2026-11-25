import type { PluginButton, PluginButtonRegistration, PluginClientContext } from "@getpaseo/plugin/client";
import { Platform } from "react-native";
import { existingChatController, onChatChange } from "./chat-controller";
import { chatAnnotationsEnabled, includeCommentsEnabled, onChatSettingsChange } from "./chat-toggle";
import { DirectivePopover } from "./directive-list";

/**
 * A pill in every agent's composer showing whether the reader's unsent instructions (their
 * comments) on earlier answers go out with their next message, and how many wait. Pressing it
 * opens the switch and the list of instructions. Shown whether or not there are any, and only on
 * web and desktop, where the plugin draws the answers they are made on.
 * `directive-attachment.tsx` attaches them.
 */

function button(agentId: string): Partial<PluginButton> {
  const on = includeCommentsEnabled();
  const items = chatAnnotationsEnabled() ? (existingChatController(agentId)?.outgoingComments()?.items ?? []) : [];
  return {
    title: "보낼 지시 목록과 포함 설정 열기",
    icon: on ? "MessageSquareQuote" : "MessageSquareOff",
    label: `${on ? "지시 포함" : "지시 제외"} ${items.length}`,
  };
}

export function installCommentPills(client: PluginClientContext): () => void {
  if (Platform.OS !== "web") return () => {};
  const pills = new Map<string, PluginButtonRegistration>();
  const lifetime = new AbortController();

  const register = (agent: { id: string; workspaceId?: string | null }) => {
    if (lifetime.signal.aborted || !agent.workspaceId) return;
    pills.get(agent.id)?.remove();
    pills.set(
      agent.id,
      client.addComposerPill({
        id: "include-comments",
        workspaceId: agent.workspaceId,
        agentId: agent.id,
        button: { ...(button(agent.id) as PluginButton), behavior: { kind: "popover", Content: DirectivePopover } },
      }),
    );
  };
  const removeAll = () => {
    for (const pill of pills.values()) pill.remove();
    pills.clear();
  };
  const stopFollowingSettings = onChatSettingsChange(() => {
    for (const [agentId, pill] of pills) pill.update(button(agentId));
  });
  const stopFollowingChats = onChatChange((agentId) => pills.get(agentId)?.update(button(agentId)));

  void client.paseo.agents
    .list({ subscribe: {}, signal: lifetime.signal })
    .then(({ subscription }) => {
      subscription.subscribe({
        snapshot: ({ entries }) => {
          removeAll();
          for (const { agent } of entries) register(agent);
        },
        update: (message) => {
          if (message.type !== "agent_update") return;
          const update = message.payload;
          if (update.kind === "upsert") return register(update.agent);
          pills.get(update.agentId)?.remove();
          pills.delete(update.agentId);
        },
      });
      return undefined;
    })
    .catch((cause: unknown) => {
      if (!lifetime.signal.aborted) console.error("[doc-ask] Could not follow agents", cause);
    });

  return () => {
    lifetime.abort();
    stopFollowingSettings();
    stopFollowingChats();
    removeAll();
  };
}
