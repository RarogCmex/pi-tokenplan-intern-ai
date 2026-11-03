/**
 * Live checks against the real TokenPlan gateway — the items the offline suite
 * cannot cover. Not part of `npm test`: run explicitly with `npm run live`.
 *
 * Cost discipline is the whole design here, because this platform bills in 墨点
 * from a monthly grant that cannot be topped up during the beta:
 *
 *  - Checks A–D and H are **rejections**. A request the gateway refuses before
 *    inference is not billed (documented in quick-start/04-model-limits-and-
 *    pricing.md: 鉴权失败、参数错误和平台自身错误不扣减积分), so they cost nothing and
 *    are run every time.
 *  - Checks E–G generate, but only on models whose published price is 0/0/0 墨点
 *    (intern-s2, Agents-A1, Atria-Dawn-Preview — 限时免费 as of 2026-10-08). They
 *    are still ledgered, because "free" is a claim until the response comes back.
 *  - Check I touches a **paid** model and is skipped unless `LIVE_ALLOW_PAID=1`.
 *  - Every generation is bounded three ways: `max_tokens` ≤ LIVE_MAX_TOKENS
 *    (default 64; check F raises it to 512 because a forced thinker needs room to
 *    finish reasoning before it emits the tool call), a client-side kill switch
 *    that aborts the stream once the output passes LIVE_MAX_CHARS (default 4000),
 *    and a wall-clock `timeoutMs`. An accepted probe cannot run away.
 *  - A cumulative 墨点 budget (LIVE_INK_BUDGET, default 0.05) stops the whole run.
 *    It is computed from the catalog's published rates and each response's
 *    `usage`, with input billed at the cache-miss rate — the documented worst
 *    case, since an upstream that cannot tell hit from miss bills everything as
 *    miss.
 *
 * Prints PASS/FAIL per check, then the ledger; exit code 1 if anything failed.
 * The ledger is appended to `research/probes/live-ledger-<date>.json` so a run is
 * auditable after the fact.
 */

import { mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { openAICompletionsApi } from "@earendil-works/pi-ai/api/openai-completions.lazy";
import { openAIResponsesApi } from "@earendil-works/pi-ai/api/openai-responses.lazy";
import {
  isContextOverflow,
  isRetryableAssistantError,
  normalizeContext,
  type AssistantMessage,
  type Model,
  type Tool,
  type TranscriptContext,
  type Usage,
} from "@earendil-works/pi-ai";
// pi 1.5.0: pi-ai no longer re-exports TypeBox. Pi maps the old import to the
// compat entry plus its bundled TypeBox at runtime, but `tsc` sees neither, so
// the builder comes from `typebox` directly — the form the 1.5.0 docs prescribe
// for new code.
import { Type } from "typebox";
import { CATALOG_BY_ID, inkCost, type CatalogEntry } from "../catalog.ts";
import { parseListing } from "../discovery.ts";
import {
  clarifyAuthError,
  clarifyErrorMessage,
  clarifyMaxTokensError,
  clarifyModelNotAvailableError,
  isQuotaExhausted,
  isThrottled,
  normalizeOverflowError,
  OVERFLOW_PREFIX,
} from "../errors.ts";
import { API_KEY_ENV_VARS, buildModels, DEFAULT_BASE_URL, PROVIDER_ID, resolveBaseUrl } from "../models.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, "..");
const BASE_URL = resolveBaseUrl();

// --- bounds --------------------------------------------------------------------

const LIVE_MAX_TOKENS = Number(process.env.LIVE_MAX_TOKENS ?? 64);
const LIVE_MAX_CHARS = Number(process.env.LIVE_MAX_CHARS ?? 4000);
const LIVE_TIMEOUT_MS = Number(process.env.LIVE_TIMEOUT_MS ?? 90_000);
const LIVE_INK_BUDGET = Number(process.env.LIVE_INK_BUDGET ?? 0.05);
const ALLOW_PAID = process.env.LIVE_ALLOW_PAID === "1";
/** Models this harness is willing to generate on without an explicit opt-in:
 *  exactly the ones the platform priced 0/0/0 on 2026-10-08. */
const FREE_MODELS = ["intern-s2", "Agents-A1", "Atria-Dawn-Preview"] as const;

// --- key -----------------------------------------------------------------------

/** pi's own agent-dir resolver, so `$PI_CODING_AGENT_DIR` and rebranded
 *  distributions are honoured: a hardcoded `~/.pi/agent/auth.json` misses a pi
 *  started with an alternate config dir, which is where `/login` stored the key. */
function loadKey(): string | undefined {
  for (const name of API_KEY_ENV_VARS) {
    const value = process.env[name]?.trim();
    if (value) return value;
  }
  const path = join(getAgentDir(), "auth.json");
  if (!existsSync(path)) return undefined;
  try {
    const auth = JSON.parse(readFileSync(path, "utf8")) as Record<string, { key?: string }>;
    return auth[PROVIDER_ID]?.key?.trim() || undefined;
  } catch {
    return undefined;
  }
}

const KEY = loadKey();

// --- ledger --------------------------------------------------------------------

interface LedgerRow {
  check: string;
  model: string | null;
  status: number;
  billed: boolean;
  input: number;
  output: number;
  cacheRead: number;
  ink: number | null;
  aborted: boolean;
  note: string;
}

const ledger: LedgerRow[] = [];
let spent = 0;

function ledgerRow(row: Omit<LedgerRow, "ink"> & { ink?: number | null }): void {
  const ink = row.ink ?? (row.model && row.billed ? inkCost(row.model, row) : 0);
  const full: LedgerRow = { ...row, ink: ink ?? null };
  ledger.push(full);
  if (full.billed && typeof ink === "number") spent += ink;
  console.log(
    `    · ${full.check}: http=${full.status} ${full.billed ? "billed" : "rejected (not billed)"} ` +
      `in=${full.input} out=${full.output}${full.cacheRead ? ` cached=${full.cacheRead}` : ""} ` +
      `= ${ink === null ? "?" : ink.toFixed(6)} 墨点${full.aborted ? " [client-aborted]" : ""}`,
  );
  if (spent > LIVE_INK_BUDGET) {
    finish();
    throw new Error(`cumulative spend ${spent.toFixed(6)} 墨点 exceeded LIVE_INK_BUDGET=${LIVE_INK_BUDGET}`);
  }
}

let failures = 0;

function report(name: string, ok: boolean, detail: string): void {
  if (!ok) failures++;
  console.log(`\n[${ok ? "PASS" : "FAIL"}] ${name}\n${detail.replace(/^/gm, "  ")}`);
}

function finish(): never | void {
  const file = join(ROOT, "research", "probes", `live-ledger-${new Date().toISOString().slice(0, 10)}.json`);
  mkdirSync(dirname(file), { recursive: true });
  const previous: LedgerRow[] = existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as LedgerRow[]) : [];
  writeFileSync(file, JSON.stringify([...previous, ...ledger], null, 1));
  const billed = ledger.filter((row) => row.billed);
  console.log(
    `\nledger: ${ledger.length} call(s), ${billed.length} accepted (2xx), ` +
      `${ledger.length - billed.length} rejected before inference\n` +
      `  spend: ${spent.toFixed(6)} 墨点 (budget ${LIVE_INK_BUDGET})\n` +
      `  per model: ${JSON.stringify(
        billed.reduce<Record<string, number>>((acc, row) => {
          const key = row.model ?? "?";
          acc[key] = (acc[key] ?? 0) + (row.ink ?? 0);
          return acc;
        }, {}),
      )}\n  appended to ${file.replace(ROOT + "/", "")}`,
  );
  console.log(failures ? `\n${failures} check(s) FAILED` : "\nall checks passed");
}

// --- transports ------------------------------------------------------------------

/** Raw call for the *rejection* checks. Nothing here may generate: each one is
 *  designed to be refused before inference, and a 2xx is treated as a failure of
 *  the check itself (it would mean the probe was billed). */
async function raw(
  check: string,
  path: string,
  body: unknown,
  options: { key?: string; expectStatus?: number; model?: string | null } = {},
): Promise<{ status: number; text: string; json: any }> {
  const response = await fetch(`${BASE_URL.replace(/\/+$/, "")}/${path}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${options.key ?? KEY}`,
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(LIVE_TIMEOUT_MS),
  });
  const text = await response.text();
  let json: any = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }
  const usage = json?.usage;
  ledgerRow({
    check,
    model: options.model ?? (body as { model?: string })?.model ?? null,
    status: response.status,
    billed: response.ok,
    input: usage?.prompt_tokens ?? 0,
    output: usage?.completion_tokens ?? 0,
    cacheRead: usage?.prompt_tokens_details?.cached_tokens ?? 0,
    aborted: false,
    note: response.ok ? "UNEXPECTED 2xx on a check that was supposed to be rejected" : text.slice(0, 160),
  });
  return { status: response.status, text, json };
}

const APIS = {
  "openai-completions": openAICompletionsApi(),
  "openai-responses": openAIResponsesApi(),
} as const;
const ALL_MODELS = buildModels(BASE_URL);

function model(id: string): Model<"openai-completions" | "openai-responses"> {
  const found = ALL_MODELS.find((m) => m.id === id);
  if (!found) throw new Error(`${id} is not in the catalog`);
  return found as Model<"openai-completions" | "openai-responses">;
}

interface LiveTurn {
  message: AssistantMessage;
  sent: Record<string, any>;
  aborted: boolean;
  ms: number;
}

/**
 * One bounded generation through pi's real adapter — the same code path a pi
 * session takes, with this plugin's model object and compat flags.
 *
 * The kill switch is the point: output characters are counted as events arrive
 * and the request is aborted past `LIVE_MAX_CHARS`, so an accepted probe cannot
 * turn into a long paid generation even if the model ignores `max_tokens`.
 */
async function turn(
  check: string,
  id: string,
  transcript: TranscriptContext,
  options: { maxTokens?: number; samplingParams?: Record<string, unknown> } = {},
): Promise<LiveTurn> {
  if (!FREE_MODELS.includes(id as (typeof FREE_MODELS)[number]) && !ALLOW_PAID) {
    throw new Error(`${id} is a paid model; set LIVE_ALLOW_PAID=1 to spend 墨点 on it`);
  }
  const controller = new AbortController();
  const started = Date.now();
  let sent: Record<string, any> = {};
  let chars = 0;
  let aborted = false;
  const onCeiling = () => {
    aborted = true;
    controller.abort(new Error(`client ceiling: ${chars} output chars > ${LIVE_MAX_CHARS}`));
  };

  const target = model(id);
  const api = APIS[target.api as keyof typeof APIS];
  const stream = api.stream(target as never, transcript, {
    apiKey: KEY,
    maxTokens: options.maxTokens ?? LIVE_MAX_TOKENS,
    samplingParams: options.samplingParams,
    signal: controller.signal,
    timeoutMs: LIVE_TIMEOUT_MS,
    maxRetries: 0, // a retry inside a probe would double the spend silently
    onPayload: (payload) => {
      sent = JSON.parse(JSON.stringify(payload)) as Record<string, any>;
      return undefined;
    },
  });

  let message: AssistantMessage | undefined;
  try {
    for await (const event of stream) {
      if (event.type === "text_delta" || event.type === "thinking_delta") {
        chars += (event.delta ?? "").length;
        if (chars > LIVE_MAX_CHARS) {
          onCeiling();
          break;
        }
      }
      if (event.type === "done" || event.type === "error") break;
    }
    message = await stream.result();
  } catch (err) {
    if (!aborted) throw err;
    message = await stream.result().catch(() => undefined);
  }
  const ms = Date.now() - started;
  const usage: Usage | undefined = message?.usage;
  ledgerRow({
    check,
    model: id,
    status: message?.stopReason === "error" ? Number(/^(\d{3})/.exec(message.errorMessage ?? "")?.[1] ?? 0) : 200,
    billed: message?.stopReason !== "error",
    input: usage?.input ?? 0,
    output: usage?.output ?? 0,
    cacheRead: usage?.cacheRead ?? 0,
    aborted,
    note: message?.stopReason === "error" ? (message.errorMessage ?? "").slice(0, 160) : `stop=${message?.stopReason} chars=${chars}`,
  });
  if (!message) throw new Error(`${check}: no message came back`);
  return { message, sent, aborted, ms };
}

function userTranscript(prompt: string, tools?: Tool[]): TranscriptContext {
  return normalizeContext({
    systemPrompt: "You are pi, a coding agent. Answer briefly.",
    messages: [{ role: "user", content: prompt, timestamp: Date.now() }],
    tools,
  });
}

function text(message: AssistantMessage): string {
  return message.content
    .filter((block) => block.type === "text")
    .map((block) => (block as { text: string }).text)
    .join("");
}

function thinking(message: AssistantMessage): string {
  return message.content
    .filter((block) => block.type === "thinking")
    .map((block) => (block as { thinking: string }).thinking)
    .join("");
}

/** The fields the platform's docs forbid and measurement showed are silently
 *  ignored. Asserted on the *live* payload, not just the offline capture. */
const FORBIDDEN_BOTH = [
  "reasoning",
  "reasoning_effort",
  "thinking",
  "enable_thinking",
  "chat_template_kwargs",
  "thinking_budget",
  "prompt_cache_retention",
  "prompt_cache_options",
  "previous_response_id",
  "service_tier",
];

/**
 * Per-surface additions. `store: false` and `prompt_cache_key` are forbidden on the
 * chat surface (compat flags suppress them there) but are emitted *unconditionally*
 * by pi's Responses adapter — no flag turns them off — so on that surface they were
 * probed instead: both sent to the live route on a 0-墨点 model on 2026-10-09, both
 * HTTP 200 with `status: completed`. Asserting them absent would fail the harness
 * for something the gateway accepts and pi cannot omit.
 */
function forbiddenFor(apiId: string): string[] {
  return apiId === "openai-responses"
    ? [...FORBIDDEN_BOTH, "max_tokens", "messages"]
    : [...FORBIDDEN_BOTH, "store", "prompt_cache_key", "max_completion_tokens"];
}

// --- checks ---------------------------------------------------------------------

async function checkListing(): Promise<void> {
  const response = await fetch(`${BASE_URL}/models`, {
    headers: { Authorization: `Bearer ${KEY}` },
    signal: AbortSignal.timeout(LIVE_TIMEOUT_MS),
  });
  const body = await response.json();
  ledgerRow({
    check: "A listing",
    model: null,
    status: response.status,
    billed: false, // documented: GET /v1/models does not deduct 墨点
    input: 0,
    output: 0,
    cacheRead: 0,
    aborted: false,
    note: `${body?.data?.length ?? 0} ids`,
  });
  const listed = parseListing(body);
  const ids = listed.map((m) => m.id);
  const known = [...CATALOG_BY_ID.keys()];
  const missing = known.filter((id) => !ids.includes(id));
  const added = ids.filter((id) => !known.includes(id));
  const windows = listed
    .filter((m) => {
      const entry = CATALOG_BY_ID.get(m.id);
      return entry && entry.contextWindow !== m.contextWindow;
    })
    .map((m) => `${m.id}: listing ${m.contextWindow} vs catalog ${CATALOG_BY_ID.get(m.id)!.contextWindow}`);
  report(
    "A. GET /v1/models accepts the key and still covers the catalog",
    response.status === 200 && missing.length === 0,
    [
      `http ${response.status}, ${ids.length} ids, free call (documented: 调用该接口不扣减墨点额度)`,
      `catalog ids missing from the listing: ${missing.length ? missing.join(", ") : "none"}`,
      `listing ids the catalog does not know (the discovery overlay would add them): ${added.length ? added.join(", ") : "none"}`,
      `window disagreements with the catalog: ${windows.length ? windows.join("; ") : "none"}`,
      windows.some((w) => w.startsWith("Atria-Dawn-Preview"))
        ? "  (expected: Atria's listing window 524288 was measured unreachable — see catalog.ts)"
        : "",
    ]
      .filter(Boolean)
      .join("\n"),
  );
}

async function checkKeyOracle(): Promise<void> {
  const impossible = await raw("B1 impossible model id", "chat/completions", {
    model: "__pi_live_no_such_model__",
    messages: [{ role: "user", content: "hi" }],
    max_tokens: 1,
  });
  const badKey = await raw(
    "B2 bad key",
    "chat/completions",
    { model: "intern-s2", messages: [{ role: "user", content: "hi" }], max_tokens: 1 },
    { key: "sk-not-a-real-key" },
  );
  const oracleHolds = impossible.status === 404 && impossible.json?.error?.code === "model_not_available";
  const authHolds = badKey.status === 401 && badKey.json?.error?.code === "invalid_api_key";
  const flattened = (status: number, jsonBody: any) => `${status}: ${JSON.stringify(jsonBody?.error ?? {})}`;
  const notAvailable = clarifyModelNotAvailableError(flattened(impossible.status, impossible.json), "x");
  const auth = clarifyAuthError(flattened(badKey.status, badKey.json));
  report(
    "B. the free key-validity oracle still holds, and both answers become readable",
    oracleHolds && authHolds && !!notAvailable && !!auth,
    [
      `impossible id → ${impossible.status} ${impossible.json?.error?.code ?? "?"} (404 = the key got past auth)`,
      `bad key → ${badKey.status} ${badKey.json?.error?.code ?? "?"}`,
      `404 rewrite: ${(notAvailable ?? "NONE").slice(0, 110)}…`,
      `401 rewrite: ${(auth ?? "NONE").slice(0, 110)}…`,
      `neither rewrite is retryable: ${
        !isRetryableAssistantError(assistant(notAvailable ?? "")) && !isRetryableAssistantError(assistant(auth ?? ""))
      }`,
    ].join("\n"),
  );
}

function assistant(errorMessage: string): AssistantMessage {
  return {
    role: "assistant",
    stopReason: "error",
    provider: PROVIDER_ID,
    api: "openai-completions",
    model: "intern-s2",
    errorMessage,
    content: [],
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
    timestamp: Date.now(),
  } as unknown as AssistantMessage;
}

async function checkCapRule(): Promise<void> {
  const entry = CATALOG_BY_ID.get("intern-s2")!;
  const over = await raw("C max_tokens over window", "chat/completions", {
    model: entry.id,
    messages: [{ role: "user", content: "hi" }],
    max_tokens: entry.contextWindow + 1,
  });
  const flattened = `${over.status}: ${JSON.stringify(over.json?.error ?? {})}`;
  const clarified = clarifyMaxTokensError(flattened);
  report(
    "C. max_tokens above the window is refused for free, and explained as a config error",
    over.status === 400 &&
      /max output tokens exceed/i.test(over.json?.error?.message ?? "") &&
      !!clarified &&
      !isContextOverflow(assistant(flattened)),
    [
      `http ${over.status}: ${over.json?.error?.message ?? over.text.slice(0, 120)}`,
      `recognised as overflow (must be false — compaction cannot fix a bad cap): ${isContextOverflow(assistant(flattened))}`,
      `rewrite: ${(clarified ?? "NONE").slice(0, 110)}…`,
    ].join("\n"),
  );
}

async function checkOverflow(): Promise<void> {
  const entry = CATALOG_BY_ID.get("intern-s2")!;
  // ~1.2× the window in filler text. On a 0-墨点 model this costs nothing either
  // way, and the request is measured to be refused before inference.
  const tokens = Math.round(entry.contextWindow * 1.2);
  const filler = "token ".repeat(tokens);
  const over = await raw("D oversized prompt", "chat/completions", {
    model: entry.id,
    messages: [{ role: "user", content: `${filler}\nReply with exactly: ok` }],
    max_tokens: 16,
  });
  const flattened = `${over.status}: ${JSON.stringify(over.json?.error ?? {})}`;
  const before = isContextOverflow(assistant(flattened));
  const rewritten = normalizeOverflowError(flattened);
  const after = rewritten ? isContextOverflow(assistant(rewritten)) : false;
  report(
    "D. an over-window prompt is refused for free, and the rewrite is what makes pi compact",
    over.status === 400 && !!rewritten && rewritten.startsWith(OVERFLOW_PREFIX) && !before && after,
    [
      `prompt ~${tokens} tokens vs a ${entry.contextWindow} window → http ${over.status}`,
      `gateway wording: ${over.json?.error?.message ?? over.text.slice(0, 120)}`,
      `pi recognises it as overflow BEFORE the rewrite: ${before} (the control — if this is true the rewrite is dead weight)`,
      `AFTER: ${after} (${rewritten ? rewritten.slice(0, 60) + "…" : "no rewrite"})`,
      `still not retryable after the rewrite: ${rewritten ? !isRetryableAssistantError(assistant(rewritten)) : "n/a"}`,
    ].join("\n"),
  );
}

async function checkStreaming(): Promise<void> {
  const { message, sent, aborted, ms } = await turn("E streaming (chat)", "intern-s2", userTranscript("Reply with exactly: ok"));
  const forbidden = forbiddenFor(model("intern-s2").api).filter((field) => field in sent);
  const ok =
    message.stopReason !== "error" &&
    sent.max_tokens === LIVE_MAX_TOKENS &&
    !("max_completion_tokens" in sent) &&
    forbidden.length === 0 &&
    sent.messages?.[0]?.role === "system";
  report(
    "E. a real streaming turn through pi's adapter, on a 0-墨点 model",
    ok,
    [
      `stopReason=${message.stopReason} in ${ms}ms${aborted ? " (client-aborted at the ceiling)" : ""}`,
      `usage: in=${message.usage.input} out=${message.usage.output} cached=${message.usage.cacheRead} reasoning=${(message.usage as { reasoning?: number }).reasoning ?? 0}`,
      `thinking blocks parsed from reasoning_content: ${thinking(message).length} chars`,
      `visible text: ${JSON.stringify(text(message).slice(0, 60))} — empty is expected at this cap: these are forced thinkers, and reasoning shares max_tokens`,
      `wire: max_tokens=${sent.max_tokens} stream=${sent.stream} stream_options=${JSON.stringify(sent.stream_options)}`,
      `forbidden fields on the wire: ${forbidden.length ? forbidden.join(", ") : "none"}`,
    ].join("\n"),
  );
}

async function checkResponses(): Promise<void> {
  // Atria-Dawn-Preview is the only 0-墨点 model the gateway serves Responses for
  // (measured 2026-10-09: intern-s2 and Agents-A1 answer 404 "does not support
  // openai_responses protocol"), so this check is free.
  const id = "Atria-Dawn-Preview";
  const { message, sent, aborted, ms } = await turn("J responses", id, userTranscript("Reply with exactly: ok"));
  const forbidden = forbiddenFor("openai-responses").filter((field) => field in sent);
  const usage = message.usage as { reasoning?: number };
  const ok =
    message.stopReason !== "error" &&
    Array.isArray(sent.input) &&
    !("messages" in sent) &&
    typeof sent.max_output_tokens === "number" &&
    sent.max_output_tokens >= 16 &&
    forbidden.length === 0;
  report(
    "J. the Responses surface through pi's own adapter, on the one 0-墨点 model that serves it",
    ok,
    [
      `stopReason=${message.stopReason} in ${ms}ms${aborted ? " (client-aborted at the ceiling)" : ""}`,
      `wire: input items=${sent.input?.length} max_output_tokens=${sent.max_output_tokens} store=${sent.store} prompt_cache_key=${sent.prompt_cache_key ?? "(absent)"}`,
      `forbidden fields on the wire: ${forbidden.length ? forbidden.join(", ") : "none"}`,
      `usage: in=${message.usage.input} out=${message.usage.output} cached=${message.usage.cacheRead} reasoning=${usage.reasoning ?? 0}`,
      `thinking blocks: ${thinking(message).length} chars; visible text: ${JSON.stringify(text(message).slice(0, 40))}`,
      "Responses reports reasoning_tokens and cached_tokens separately, which the chat route did not — the reason this surface is worth serving.",
    ].join("\n"),
  );
}

async function checkTools(): Promise<void> {
  const tool: Tool = {
    name: "get_weather",
    description: "Look up the current weather for a city.",
    parameters: Type.Object({
      city: Type.String({ description: "City name" }),
      unit: Type.Optional(Type.Union([Type.Literal("celsius"), Type.Literal("fahrenheit")])),
    }),
  };
  const { message, sent } = await turn(
    "F tool call",
    "intern-s2",
    userTranscript("What is the weather in Shanghai right now? You must call the tool.", [tool]),
    { maxTokens: 512 },
  );
  const calls = message.content.filter((block) => block.type === "toolCall") as { name: string; arguments: unknown }[];
  const first = calls[0];
  const argsOk = !!first && typeof first.arguments === "object" && first.arguments !== null;
  report(
    "F. a tool round-trips: finish reason toolUse, one call, real JSON arguments",
    message.stopReason === "toolUse" && calls.length === 1 && first?.name === "get_weather" && argsOk,
    [
      `stopReason=${message.stopReason}`,
      `tool calls: ${JSON.stringify(calls.map((c) => ({ name: c.name, arguments: c.arguments })))}`,
      `reasoning before the call: ${thinking(message).length} chars (a forced thinker spends part of max_tokens on it — this is why the catalog publishes 16384, not 4096)`,
      `wire tools[0]: ${JSON.stringify(sent.tools?.[0])?.slice(0, 200)}`,
      `strict flag sent: ${sent.tools?.[0] && "strict" in sent.tools[0].function}`,
    ].join("\n"),
  );
}

async function checkToolsResponses(): Promise<void> {
  const tool: Tool = {
    name: "get_weather",
    description: "Look up the current weather for a city.",
    parameters: Type.Object({ city: Type.String({ description: "City name" }) }),
  };
  const { message, sent } = await turn(
    "F2 tool call (responses)",
    "Atria-Dawn-Preview",
    userTranscript("What is the weather in Shanghai right now? You must call the tool.", [tool]),
    { maxTokens: 512 },
  );
  const calls = message.content.filter((block) => block.type === "toolCall") as { name: string; arguments: unknown }[];
  report(
    "F2. a tool round-trips on the Responses surface too (flat tool schema, function_call items)",
    message.stopReason === "toolUse" && calls.length === 1 && calls[0]!.name === "get_weather",
    [
      `stopReason=${message.stopReason}`,
      `tool calls: ${JSON.stringify(calls.map((c) => ({ name: c.name, arguments: c.arguments })))}`,
      `wire tools[0]: ${JSON.stringify(sent.tools?.[0])?.slice(0, 180)}`,
      `flat schema (no nested "function" key): ${sent.tools?.[0] ? !("function" in sent.tools[0]) : "n/a"}`,
    ].join("\n"),
  );
}

async function checkQuotaWording(): Promise<void> {
  // Cannot be forced: an exhausted balance is an account state, and emptying this
  // one to test an error message would be the most expensive check in the file.
  // So the classification is asserted against the documented body, offline, and
  // this "check" reports that it is unverified live — the honest third state.
  const documented =
    '429: {"message":"Insufficient 墨点 quota.","type":"quota_exceeded","param":null,"code":"quota_exceeded"}';
  report(
    "G. quota_exceeded classification (documented body; NOT verifiable live without emptying the account)",
    isQuotaExhausted(documented) &&
      isRetryableAssistantError(assistant(documented)) &&
      !isRetryableAssistantError(assistant(clarifyErrorMessage(documented) ?? "")) &&
      !isQuotaExhausted('429: {"message":"Cluster RPM rate limit exceeded.","code":"upstream_request_rejected"}'),
    [
      `pi retries the documented body as-is: ${isRetryableAssistantError(assistant(documented))} (this is the bug)`,
      `after the rewrite: ${!isRetryableAssistantError(assistant(clarifyErrorMessage(documented) ?? "")) ? "not retryable" : "STILL RETRYABLE"}`,
      `the measured cluster throttle is not mistaken for it: ${!isQuotaExhausted('429: {"message":"Cluster RPM rate limit exceeded.","code":"upstream_request_rejected"}')}`,
      "live verification would require spending the whole 墨点 grant; deliberately not done.",
    ].join("\n"),
  );
}

async function checkAuthPath(): Promise<void> {
  const badKey = await raw(
    "H bad key",
    "chat/completions",
    { model: "intern-s2", messages: [{ role: "user", content: "hi" }], max_tokens: 1 },
    { key: "sk-not-a-real-key" },
  );
  // The same failure through pi's real adapter, so the message users see in print
  // mode is the one being asserted.
  const authTarget = model("intern-s2");
  const stream = APIS[authTarget.api as keyof typeof APIS].stream(authTarget as never, userTranscript("Reply with exactly: ok"), {
    apiKey: "sk-not-a-real-key",
    maxTokens: 8,
    timeoutMs: LIVE_TIMEOUT_MS,
    maxRetries: 0,
  });
  const message = await stream.result();
  const rewritten = clarifyErrorMessage(message.errorMessage ?? "", "intern-s2", BASE_URL);
  report(
    "H. a bad key becomes a readable, non-retryable sentence in pi's own message",
    badKey.status === 401 && message.stopReason === "error" && !!rewritten && /login/.test(rewritten),
    [
      `raw http ${badKey.status}: ${badKey.json?.error?.message ?? "?"}`,
      `pi's message: ${(message.errorMessage ?? "").slice(0, 120)}`,
      `rewritten: ${(rewritten ?? "NONE").slice(0, 160)}…`,
      `retryable after the rewrite (must be false): ${isRetryableAssistantError(assistant(rewritten ?? message.errorMessage ?? ""))}`,
    ].join("\n"),
  );
}

async function checkPaidModel(): Promise<void> {
  if (!ALLOW_PAID) {
    console.log("\n[SKIP] I. paid-model sanity — set LIVE_ALLOW_PAID=1 to spend 墨点");
    return;
  }
  const id = "qwen3.8-27b"; // cheapest third-party model: 0.8 / 2.7 墨点 per M
  const entry = CATALOG_BY_ID.get(id)! as CatalogEntry;
  const { message } = await turn("I paid sanity", id, userTranscript("Reply with exactly: ok"), { maxTokens: 64 });
  const cost = inkCost(id, { input: message.usage.input, output: message.usage.output, cacheRead: message.usage.cacheRead });
  report(
    "I. the cheapest paid model answers, and the 墨点 cost matches the published rates",
    message.stopReason !== "error" && cost !== null && cost < 0.01,
    [
      `${id}: in=${message.usage.input} out=${message.usage.output} → ${cost?.toFixed(6)} 墨点`,
      `rates used: ${entry.ink.hit}/${entry.ink.miss}/${entry.ink.out} 墨点 per M (hit/miss/out)`,
      `a 10-墨点 monthly grant buys roughly ${cost ? Math.round(10 / cost).toLocaleString("en-US") : "?"} calls of this size`,
    ].join("\n"),
  );
}

// --- main -----------------------------------------------------------------------

if (!KEY) {
  console.log(
    `No TokenPlan key found. Set ${API_KEY_ENV_VARS.join(" or ")}, run \`/login ${PROVIDER_ID}\` in pi, ` +
      `or put one in ${join(getAgentDir(), "auth.json")}.\nNothing was called; no 墨点 spent.`,
  );
  process.exit(0);
}

console.log(
  `TokenPlan live checks — ${BASE_URL}\n` +
    `bounds: max_tokens ≤ ${LIVE_MAX_TOKENS} (tool check 512), output ceiling ${LIVE_MAX_CHARS} chars, ` +
    `wall clock ${LIVE_TIMEOUT_MS / 1000}s, budget ${LIVE_INK_BUDGET} 墨点, paid models ${ALLOW_PAID ? "ALLOWED" : "skipped"}\n`,
);

try {
  await checkListing();
  await checkKeyOracle();
  await checkCapRule();
  await checkOverflow();
  await checkStreaming();
  await checkResponses();
  await checkTools();
  await checkToolsResponses();
  await checkQuotaWording();
  await checkAuthPath();
  await checkPaidModel();
} catch (err) {
  failures++;
  console.log(`\n[FAIL] the run stopped: ${(err as Error)?.message ?? err}`);
} finally {
  finish();
}

process.exit(failures ? 1 : 0);
