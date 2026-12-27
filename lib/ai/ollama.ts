import { getEnv } from "@/lib/env";

export type AiErrorCode = "UNREACHABLE" | "MODEL_MISSING" | "TIMEOUT" | "BAD_RESPONSE" | "OTHER";
export class AiError extends Error {
  constructor(public code: AiErrorCode, message: string) {
    super(message);
  }
}

export type ChatMessage = { role: "system" | "user" | "assistant"; content: string };
/** Anything that turns messages into the model's raw text answer. Tests inject fakes here. */
export type ChatFn = (messages: ChatMessage[], format: object) => Promise<string>;

export type OllamaConfig = { baseUrl: string; model: string; timeoutMs: number };
export function ollamaConfig(): OllamaConfig {
  const e = getEnv();
  return { baseUrl: e.OLLAMA_BASE_URL.replace(/\/$/, ""), model: e.OLLAMA_MODEL, timeoutMs: e.OLLAMA_TIMEOUT_MS };
}

const pullHint = (model: string) => `Model "${model}" is not installed in Ollama. Run: ollama pull ${model}`;

/** One non-streaming chat call with a JSON schema in `format`, so the model is constrained to valid JSON. */
export async function ollamaChat(messages: ChatMessage[], format: object, cfg: OllamaConfig = ollamaConfig(), fetchImpl: typeof fetch = fetch): Promise<string> {
  let res: Response;
  try {
    res = await fetchImpl(`${cfg.baseUrl}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model: cfg.model, messages, stream: false, format, options: { temperature: 0.3, num_ctx: 4096 } }),
      signal: AbortSignal.timeout(cfg.timeoutMs),
    });
  } catch (err) {
    const e = err as Error;
    if (e.name === "TimeoutError" || e.name === "AbortError") throw new AiError("TIMEOUT", `Ollama did not answer within ${Math.round(cfg.timeoutMs / 1000)} seconds. A larger model or a slow CPU may need a higher OLLAMA_TIMEOUT_MS.`);
    throw new AiError("UNREACHABLE", `Cannot reach Ollama at ${cfg.baseUrl}. Start it with "ollama serve".`);
  }
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { error?: string };
    if (res.status === 404 || /not found/i.test(body.error ?? "")) throw new AiError("MODEL_MISSING", pullHint(cfg.model));
    throw new AiError("OTHER", `Ollama returned ${res.status}: ${(body.error ?? "unknown error").slice(0, 200)}`);
  }
  const data = (await res.json().catch(() => null)) as { message?: { content?: unknown } } | null;
  const content = data?.message?.content;
  if (typeof content !== "string" || !content.trim()) throw new AiError("BAD_RESPONSE", "Ollama returned an empty response.");
  return content;
}

export type OllamaStatus = { reachable: boolean; modelInstalled: boolean; model: string; baseUrl: string; installedModels: string[]; error?: string };

export async function ollamaStatus(cfg: OllamaConfig = ollamaConfig(), fetchImpl: typeof fetch = fetch): Promise<OllamaStatus> {
  const base = { model: cfg.model, baseUrl: cfg.baseUrl };
  try {
    const res = await fetchImpl(`${cfg.baseUrl}/api/tags`, { signal: AbortSignal.timeout(5000) });
    if (!res.ok) return { ...base, reachable: true, modelInstalled: false, installedModels: [], error: `Ollama returned ${res.status}` };
    const data = (await res.json()) as { models?: { name?: string }[] };
    const names = (data.models ?? []).flatMap((m) => (m.name ? [m.name] : []));
    const want = cfg.model.includes(":") ? cfg.model : `${cfg.model}:latest`;
    return { ...base, reachable: true, modelInstalled: names.includes(want), installedModels: names };
  } catch {
    return { ...base, reachable: false, modelInstalled: false, installedModels: [], error: `Cannot reach Ollama at ${cfg.baseUrl}. Start it with "ollama serve".` };
  }
}
