import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { AiError, ollamaChat, ollamaConfig, ollamaStatus, type OllamaConfig } from "@/lib/ai/ollama";
import { resetEnvCache } from "@/lib/env";

/** A tiny local HTTP server that speaks Ollama's wire format. It is a stub, not a real model. */
let server: http.Server | null = null;
const requests: { url?: string; body: any }[] = [];
async function stub(handler: (req: http.IncomingMessage, res: http.ServerResponse, body: any) => void): Promise<OllamaConfig> {
  server = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => { const body = raw ? JSON.parse(raw) : undefined; requests.push({ url: req.url, body }); handler(req, res, body); });
  });
  await new Promise<void>((r) => server!.listen(0, "127.0.0.1", r));
  return { baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, model: "llama3.2:3b", timeoutMs: 2000 };
}
afterEach(async () => { requests.length = 0; if (server) await new Promise((r) => server!.close(r)); server = null; });
const reply = (res: http.ServerResponse, status: number, body: unknown) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(body)); };

describe("ollamaChat", () => {
  it("sends a non-streaming chat request with the model and JSON schema, and returns the content", async () => {
    const cfg = await stub((_q, res) => reply(res, 200, { message: { role: "assistant", content: '{"ok":true}' } }));
    const format = { type: "object" };
    expect(await ollamaChat([{ role: "user", content: "hi" }], format, cfg)).toBe('{"ok":true}');
    expect(requests[0]?.url).toBe("/api/chat");
    expect(requests[0]?.body).toMatchObject({ model: "llama3.2:3b", stream: false, format, messages: [{ role: "user", content: "hi" }], options: { temperature: 0.3 } });
  });
  it("maps failures to typed, actionable errors", async () => {
    const missing = await stub((_q, res) => reply(res, 404, { error: "model 'llama3.2:3b' not found" }));
    await expect(ollamaChat([], {}, missing)).rejects.toMatchObject({ code: "MODEL_MISSING", message: expect.stringContaining("ollama pull llama3.2:3b") });
    await new Promise((r) => server!.close(r)); server = null;

    const broken = await stub((_q, res) => reply(res, 500, { error: "out of memory" }));
    await expect(ollamaChat([], {}, broken)).rejects.toMatchObject({ code: "OTHER", message: expect.stringContaining("out of memory") });
    await new Promise((r) => server!.close(r)); server = null;

    const empty = await stub((_q, res) => reply(res, 200, { message: { content: "  " } }));
    await expect(ollamaChat([], {}, empty)).rejects.toMatchObject({ code: "BAD_RESPONSE" });
    await new Promise((r) => server!.close(r)); server = null;

    const slow = await stub(() => { /* never answers */ });
    await expect(ollamaChat([], {}, { ...slow, timeoutMs: 150 })).rejects.toMatchObject({ code: "TIMEOUT" });
  });
  it("reports an unreachable server", async () => {
    const cfg = await stub((_q, res) => reply(res, 200, {}));
    await new Promise((r) => server!.close(r)); server = null;
    const err = await ollamaChat([], {}, cfg).catch((e) => e);
    expect(err).toBeInstanceOf(AiError);
    expect(err).toMatchObject({ code: "UNREACHABLE", message: expect.stringContaining("ollama serve") });
  });
});

describe("ollamaStatus", () => {
  it("detects the configured model, with or without :latest", async () => {
    const cfg = await stub((_q, res) => reply(res, 200, { models: [{ name: "llama3.2:3b" }, { name: "mistral:latest" }] }));
    expect(await ollamaStatus(cfg)).toMatchObject({ reachable: true, modelInstalled: true, installedModels: ["llama3.2:3b", "mistral:latest"] });
    expect(await ollamaStatus({ ...cfg, model: "mistral" })).toMatchObject({ modelInstalled: true });
    expect(await ollamaStatus({ ...cfg, model: "qwen2.5:7b" })).toMatchObject({ reachable: true, modelInstalled: false });
  });
  it("reports unreachable without throwing", async () => {
    expect(await ollamaStatus({ baseUrl: "http://127.0.0.1:1", model: "x", timeoutMs: 500 })).toMatchObject({ reachable: false, modelInstalled: false, error: expect.stringContaining("Cannot reach") });
  });
});

describe("configuration", () => {
  it("defaults to llama3.2:3b on localhost and honours overrides", () => {
    resetEnvCache();
    expect(ollamaConfig()).toEqual({ baseUrl: "http://localhost:11434", model: "llama3.2:3b", timeoutMs: 180000 });
    const saved = { ...process.env };
    process.env.OLLAMA_MODEL = "llama3.1:8b"; process.env.OLLAMA_BASE_URL = "http://gpu-box:11434/"; process.env.OLLAMA_TIMEOUT_MS = "60000";
    resetEnvCache();
    expect(ollamaConfig()).toEqual({ baseUrl: "http://gpu-box:11434", model: "llama3.1:8b", timeoutMs: 60000 });
    for (const k of ["OLLAMA_MODEL", "OLLAMA_BASE_URL", "OLLAMA_TIMEOUT_MS"]) delete process.env[k];
    Object.assign(process.env, saved);
    resetEnvCache();
  });
});
