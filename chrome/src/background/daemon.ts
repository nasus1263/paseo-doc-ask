import { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import type { ConnectionStatus, Workspace } from "../messages";

/** The plugin whose RPCs the extension calls: the same `paseo-doc-ask` the Paseo app uses. */
const PLUGIN_ID = "paseo-doc-ask";

interface Contract {
  name: string;
}

/** One connection to the Paseo daemon, calling the plugin's RPCs over it. */
export class Daemon {
  private client: DaemonClient | null = null;
  private stopStatus: (() => void) | null = null;
  status: ConnectionStatus = "unset";
  error: string | null = null;

  constructor(private readonly onChange: () => void) {}

  /** Connects to `url` with `password`, dropping any earlier connection. */
  async connect(url: string, password: string): Promise<void> {
    this.disconnect();
    if (!url) {
      this.set("unset", null);
      return;
    }
    const client = new DaemonClient({
      url,
      clientId: `doc-ask-chrome-${crypto.randomUUID()}`,
      clientType: "browser",
      ...(password ? { password } : {}),
      reconnect: { enabled: true },
    });
    this.client = client;
    this.stopStatus = client.subscribeConnectionStatus((state) => {
      if (this.client !== client) return;
      if (state.status === "connected") this.set("connected", null);
      else if (state.status === "connecting") this.set("connecting", this.error);
      else if (state.status === "disconnected") this.set("disconnected", state.reason ?? client.lastError);
    });
    this.set("connecting", null);
    try {
      await client.connect();
      if (this.client === client) this.set("connected", null);
    } catch (cause) {
      if (this.client === client) this.set("error", client.lastError ?? message(cause));
    }
  }

  disconnect(): void {
    this.stopStatus?.();
    this.stopStatus = null;
    const client = this.client;
    this.client = null;
    if (client) void client.close().catch(() => undefined);
  }

  private set(status: ConnectionStatus, error: string | null): void {
    this.status = status;
    this.error = error;
    this.onChange();
  }

  private connected(): DaemonClient {
    if (!this.client || this.status !== "connected") throw new Error("Paseo 데몬에 연결되지 않았습니다.");
    return this.client;
  }

  /**
   * Calls plugin RPC `rpc`. An explanation can take minutes, longer than the SDK's default
   * request timeout, so the request is sent with its own.
   */
  async call<O>(rpc: Contract, input: unknown, timeoutMs = 60_000): Promise<O> {
    const client = this.connected() as unknown as {
      sendCorrelatedSessionRequest(params: {
        message: { type: string; pluginId: string; method: string; input: unknown };
        responseType: string;
        timeout: number;
      }): Promise<{ output?: unknown }>;
    };
    const payload = await client.sendCorrelatedSessionRequest({
      message: { type: "plugin.rpc.invoke.request", pluginId: PLUGIN_ID, method: rpc.name, input },
      responseType: "plugin.rpc.invoke.response",
      timeout: timeoutMs,
    });
    return payload.output as O;
  }

  /** Follows plugin subscription `rpc`; returns the function that stops following. */
  subscribe<E>(rpc: Contract, input: unknown, onEvent: (event: E) => void): () => void {
    const subscription = this.connected().observePluginRpc(PLUGIN_ID, rpc.name, input);
    const stop = subscription.subscribe({
      snapshot: () => {},
      update: (message) => {
        if (message.type === "plugin.rpc.event") onEvent(message.payload.event as E);
      },
      error: (cause) => console.error(`[doc-ask] ${rpc.name} subscription failed`, cause),
    });
    subscription.ready.catch((cause: unknown) => console.error(`[doc-ask] Could not follow ${rpc.name}`, cause));
    return () => {
      stop();
      void subscription.release().catch(() => undefined);
    };
  }

  async workspaces(): Promise<Workspace[]> {
    const { entries } = await this.connected().fetchWorkspaces();
    return entries.map((entry) => ({
      id: entry.id,
      name: entry.projectDisplayName === entry.name ? entry.name : `${entry.projectDisplayName} / ${entry.name}`,
      directory: entry.workspaceDirectory ?? entry.projectRootPath,
    }));
  }
}

export function message(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}
