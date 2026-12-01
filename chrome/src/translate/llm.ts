import { DEFAULT_LLM, type Explanation, type LlmSettings, normalize, parseJson, systemPrompt, userPrompt } from "./logic";

/** The local LLM: an OpenAI-compatible endpoint (vLLM, LiteLLM, llama.cpp, …), as ming_helper. */

const KEYS = ["llmBaseUrl", "llmModel", "llmApiKey", "targetLang"] as const;
const TIMEOUT_MS = 60_000;

export async function loadLlmSettings(): Promise<LlmSettings> {
  const stored = await chrome.storage.local.get([...KEYS]);
  return {
    baseUrl: (stored.llmBaseUrl as string | undefined) || DEFAULT_LLM.baseUrl,
    model: (stored.llmModel as string | undefined) ?? "",
    apiKey: (stored.llmApiKey as string | undefined) ?? "",
    targetLang: (stored.targetLang as string | undefined) || DEFAULT_LLM.targetLang,
  };
}

export async function saveLlmSettings(settings: LlmSettings): Promise<void> {
  await chrome.storage.local.set({
    llmBaseUrl: settings.baseUrl.trim(),
    llmModel: settings.model.trim(),
    llmApiKey: settings.apiKey,
    targetLang: settings.targetLang.trim(),
  });
}

/** The origin pattern the extension needs host permission for to reach `baseUrl`. */
export function originPattern(baseUrl: string): string | null {
  try {
    return `${new URL(baseUrl).origin}/*`;
  } catch {
    return null;
  }
}

async function request(settings: LlmSettings, path: string, body?: unknown): Promise<unknown> {
  const response = await fetch(`${settings.baseUrl.replace(/\/+$/, "")}${path}`, {
    method: body ? "POST" : "GET",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${settings.apiKey || "EMPTY"}` },
    ...(body ? { body: JSON.stringify(body) } : {}),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`LLM ${response.status}: ${(await response.text()).slice(0, 200)}`);
  return response.json();
}

export async function listModels(settings: LlmSettings): Promise<string[]> {
  const data = (await request(settings, "/models")) as { data?: { id: string }[] };
  return (data.data ?? []).map((model) => model.id);
}

/** The model to use: the one set, else the server's first. */
async function modelFor(settings: LlmSettings): Promise<string> {
  if (settings.model) return settings.model;
  const [first] = await listModels(settings);
  if (!first) throw new Error("LLM 서버에 모델이 없습니다.");
  return first;
}

export async function explain(settings: LlmSettings, selected: string, context: string): Promise<{ result: Explanation; model: string }> {
  const model = await modelFor(settings);
  const data = (await request(settings, "/chat/completions", {
    model,
    messages: [
      { role: "system", content: systemPrompt(settings.targetLang) },
      { role: "user", content: userPrompt(selected, context) },
    ],
    temperature: 0.3,
    max_tokens: 1500,
    response_format: { type: "json_object" },
  })) as { choices?: { message?: { content?: string } }[] };
  const content = data.choices?.[0]?.message?.content ?? "";
  return { result: normalize(parseJson(content)), model };
}
