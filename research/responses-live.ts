/**
 * Scratch: what does pi's real Responses adapter put on the wire for this gateway,
 * and does the gateway accept it?
 *
 * Two steps, because the honest order is "capture offline, then send the captured
 * bytes": pi-ai's Responses `buildParams` emits two fields no compat flag can turn
 * off (`store: false`, and `prompt_cache_key` whenever a session id exists), and
 * neither is documented by this platform. Guessing that they are ignored is how a
 * silent 400 or a silently dropped cache key ends up in production.
 *
 * Runs on Atria-Dawn-Preview — the only 0-墨点 model that serves Responses — so the
 * accepted calls cost nothing. Output capped at the route's measured floor (16).
 *
 * Usage: node --import ./test/no-network.ts research/responses-live.ts
 */

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { normalizeContext, Type, type Tool, type TranscriptContext } from "@earendil-works/pi-ai";
import { openAIResponsesApi } from "@earendil-works/pi-ai/api/openai-responses.lazy";
import { buildModels, DEFAULT_BASE_URL } from "../models.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const secret = Object.fromEntries(
  readFileSync(join(ROOT, "secret.env"), "utf8")
    .split("\n")
    .map((line) => /^\s*export\s+([A-Z_]+)=(.*)$/.exec(line))
    .filter(Boolean)
    .map((m) => [m![1], m![2].trim()]),
);
const BASE = (secret.URL ?? DEFAULT_BASE_URL).replace(/\/+$/, "");
const KEY = secret.KEY!;

const api = openAIResponsesApi();
const models = buildModels(BASE);
const atria = models.find((m) => m.id === "Atria-Dawn-Preview")!;
console.log(`Atria api = ${atria.api} (expect openai-responses)`);

const tool: Tool = {
  name: "get_weather",
  description: "Look up the current weather for a city.",
  parameters: Type.Object({ city: Type.String({ description: "City name" }) }),
};

function transcript(tools?: Tool[]): TranscriptContext {
  return normalizeContext({
    systemPrompt: "You are pi, a coding agent. Answer briefly.",
    messages: [{ role: "user", content: "Reply with exactly: ok", timestamp: Date.now() }],
    tools,
  });
}

/** Step 1: capture the exact bytes pi would send (no network). */
async function capture(options: { sessionId?: string; tools?: Tool[]; maxTokens?: number }) {
  let payload: Record<string, any> | undefined;
  let url: string | undefined;
  const stream = api.streamSimple(atria, transcript(options.tools), {
    apiKey: "sk_capture",
    maxTokens: options.maxTokens ?? 16,
    sessionId: options.sessionId,
    onPayload: (body) => {
      payload = JSON.parse(JSON.stringify(body)) as Record<string, any>;
      return undefined;
    },
    fetch: ((u: unknown) => {
      url = String(u);
      throw new Error("capture only");
    }) as unknown as typeof fetch,
  } as never);
  for await (const event of stream) if (event.type === "error" || event.type === "done") break;
  return { payload: payload!, url: url! };
}

/** Step 2: send those bytes to the real gateway and report what came back. */
async function send(label: string, url: string, payload: Record<string, any>) {
  const response = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${KEY}` },
    body: JSON.stringify({ ...payload, stream: false }),
    signal: AbortSignal.timeout(90_000),
  });
  const text = await response.text();
  let json: any = null;
  try {
    json = JSON.parse(text);
  } catch {
    /* non-JSON */
  }
  const usage = json?.usage;
  const kinds = Array.isArray(json?.output) ? json.output.map((o: any) => o.type) : null;
  console.log(
    `\n[${label}] http=${response.status}${json?.error ? ` code=${json.error.code} msg=${json.error.message}` : ""}` +
      `${usage ? ` usage=in:${usage.input_tokens} out:${usage.output_tokens} reasoning:${usage.output_tokens_details?.reasoning_tokens} cached:${usage.input_tokens_details?.cached_tokens}` : ""}` +
      `${kinds ? ` output=[${kinds.join(",")}] status=${json.status}` : ""}`,
  );
  if (!json?.error && !usage) console.log(`  body: ${text.slice(0, 300)}`);
  return response.status;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

console.log("\n=== captured payload, plain turn (no session id) ===");
const plain = await capture({});
console.log(`  url: ${plain.url}`);
console.log(`  keys: ${Object.keys(plain.payload).join(", ")}`);
console.log(`  body: ${JSON.stringify(plain.payload).slice(0, 500)}`);
await send("plain", plain.url, plain.payload);

await sleep(11_000);
console.log("\n=== captured payload, with a session id (forces prompt_cache_key) ===");
const withSession = await capture({ sessionId: "pi-live-session-0001" });
console.log(`  body: ${JSON.stringify(withSession.payload).slice(0, 500)}`);
await send("session", withSession.url, withSession.payload);

await sleep(11_000);
console.log("\n=== captured payload, with a tool ===");
const withTool = await capture({ tools: [tool], maxTokens: 512 });
console.log(`  tools[0]: ${JSON.stringify(withTool.payload.tools?.[0])?.slice(0, 260)}`);
await send("tool", withTool.url, withTool.payload);

await sleep(11_000);
console.log("\n=== control: the two undocumented fields, sent alone ===");
for (const extra of [{ store: false }, { prompt_cache_key: "pi-live-session-0001" }, { store: false, prompt_cache_key: "x" }]) {
  const body = { model: "Atria-Dawn-Preview", input: "Reply with exactly: ok", max_output_tokens: 16, stream: false, ...extra };
  const response = await fetch(`${BASE}/responses`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${KEY}` },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(90_000),
  });
  const text = await response.text();
  console.log(`  ${JSON.stringify(extra)} → http=${response.status} ${text.slice(0, 150)}`);
  await sleep(11_000);
}
