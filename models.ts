/**
 * Catalog → pi `Model` conversion.
 *
 * Three things pi cannot infer for this gateway, and one it would get wrong:
 *
 *  1. **Currency.** The platform bills in 墨点 (ink dots), not in any fiat
 *     currency, and publishes no exchange rate. pi's `ModelCost` is USD per
 *     million tokens. Handing it the 墨点 numbers would print "$28.00 per M
 *     output tokens" for GLM-5.3, which is not a conversion, it is a lie — so pi
 *     gets zeros (its documented "price unknown" shape) and the 墨点 rates stay
 *     in `catalog.ts`, where the README and `live/check.ts` read them. An
 *     operator who has a rate they trust can supply one with
 *     `TOKENPLAN_INK_PER_USD`; there is deliberately no default.
 *
 *  2. **Thinking.** There is no thinking control (measured: five different
 *     spellings all return HTTP 200 and are ignored — see
 *     `NO_THINKING_CONTROL` in catalog.ts). So `reasoning: false`, which also
 *     stops pi from emitting any reasoning parameter.
 *
 *  3. **Request shape.** `discovery-api.intern-ai.org.cn` matches none of
 *     pi-ai's auto-detection branches (`detectCompat`, pi-ai 1.1.0
 *     `dist/api/openai-completions.js:1221-1310`), so four auto-detected
 *     defaults are wrong for it. Every flag below is set deliberately and each
 *     carries the measurement that decided it.
 *
 *  4. **`promptCache` is not declared.** Declaring it makes pi send extra
 *     cache-warming requests (which are billed) — see the README. Caching on
 *     this gateway is implicit and upstream-dependent: two identical prompts
 *     back to back on the chat route both reported
 *     `prompt_tokens_details.cached_tokens: 0`, while the Responses route
 *     reported `input_tokens_details.cached_tokens: 17` on a first call.
 */

import type { Model, ModelCost, OpenAICompletionsCompat } from "@earendil-works/pi-ai";
import {
  CATALOG,
  PUBLISHED_MAX_TOKENS,
  type CatalogEntry,
  type GatewayApi,
  type InkPrice,
} from "./catalog.ts";

export type { GatewayApi } from "./catalog.ts";

export const PROVIDER_ID = "tokenplan-intern-ai";
export const PROVIDER_NAME = "书生·端砚 TokenPlan";
export const DEFAULT_BASE_URL = "https://discovery-api.intern-ai.org.cn/v1";

/**
 * Where a key is created and where the 墨点 balance lives. One constant on
 * purpose: the login prompt and the quota error rewrite print the same URL, and
 * two literals would drift.
 *
 * The balance has **no API reachable with a model key** — measured 2026-10-08:
 * `GET https://discovery.intern-ai.org.cn/api/tokenplan/v1/credits/balance`
 * (and `/models`, `/usage/summary`, and the same paths on
 * `discovery-usercenter.intern-ai.org.cn`) all answer
 * `401 {"msgCode":"A0211","msg":"user token expired"}`, because those routes
 * want an SSO *session* token. So the console is the only place a user can see
 * what they have left, which is exactly what the quota error has to say.
 */
export const CONSOLE_URL = "https://discovery.intern-ai.org.cn/token-plan/home";
export const DOCS_URL = "https://discovery.intern-ai.org.cn/docs/";

/** Env vars checked for a key, in order. The platform documents
 *  `TOKENPLAN_API_KEY`; the plugin-prefixed one is checked first because
 *  "Token Plan" is also the name of unrelated Alibaba Bailian / Tencent
 *  TokenHub products whose keys must not be picked up by accident (pi itself
 *  ships `qwen-token-plan` with `QWEN_TOKEN_PLAN_API_KEY`). */
export const API_KEY_ENV_VARS = ["TOKENPLAN_INTERN_AI_API_KEY", "TOKENPLAN_API_KEY"] as const;
export const BASE_URL_ENV_VAR = "TOKENPLAN_INTERN_AI_BASE_URL";
export const INK_PER_USD_ENV_VAR = "TOKENPLAN_INK_PER_USD";
export const API_KEY_AUTH_NAME = "TokenPlan (书生·端砚) API key";

type EnvReader = (name: string) => string | undefined;

const processEnv: EnvReader = (name) =>
  typeof process !== "undefined" ? process.env?.[name] : undefined;

/** Endpoint override for a proxy or a mirror. Trailing slashes are stripped so
 *  `${baseUrl}/chat/completions` never doubles up. */
export function resolveBaseUrl(env: EnvReader = processEnv): string {
  const trimmed = env(BASE_URL_ENV_VAR)?.trim().replace(/\/+$/, "");
  return trimmed ? trimmed : DEFAULT_BASE_URL;
}

/**
 * USD per 1 墨点, or 0 when unset/invalid.
 *
 * Zero is the honest default: pi then reports $0.00 for these models, which
 * reads as "this plugin does not know the price" rather than as "this is free".
 * (The three 限时免费 models *are* free, but the other seven are not — and the
 * plugin cannot tell an operator's account state from the catalog.)
 */
export function inkPerUsd(env: EnvReader = processEnv): number {
  const raw = env(INK_PER_USD_ENV_VAR);
  const parsed = raw === undefined ? Number.NaN : Number.parseFloat(raw);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
}

const USD_DECIMALS = 1e6;

export function inkToUsd(ink: number, rate: number): number {
  if (!(rate > 0)) return 0;
  return Math.round(ink * rate * USD_DECIMALS) / USD_DECIMALS;
}

/**
 * 墨点 rates → pi's USD `ModelCost`.
 *
 * `cacheRead` gets the published cache-hit rate and `cacheWrite` stays 0: the
 * platform publishes three rates (hit input, miss input, output) and no
 * cache-write rate, and pi-ai already maps the gateway's
 * `prompt_tokens_details.cached_tokens` onto `usage.cacheRead`
 * (`dist/api/openai-completions.js:1165`, pi-ai 1.1.0). With the default rate of
 * 0 every field is 0 — the conversion is here so that an operator-supplied rate
 * produces the right *shape*, not so that pi can guess a price.
 */
export function toCost(ink: InkPrice, rate: number): ModelCost {
  return {
    input: inkToUsd(ink.miss, rate),
    output: inkToUsd(ink.out, rate),
    cacheRead: inkToUsd(ink.hit, rate),
    cacheWrite: 0,
  };
}

export const ZERO_COST: ModelCost = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };

/**
 * Compatibility flags for `discovery-api.intern-ai.org.cn/v1/chat/completions`.
 *
 * Auto-detection classifies this host as a vanilla OpenAI endpoint
 * (`isNonStandard` false, no branch matches), which gets four things wrong. Each
 * line below is a measured correction, dated 2026-10-08 on pi-ai 1.1.0:
 *
 *  - maxTokensField        the docs list `max_tokens`; the detected default is
 *                          `max_completion_tokens`. Both were measured enforced
 *                          (`max_tokens: 1` and `max_completion_tokens: 1` each
 *                          returned `completion_tokens: 1`, `finish_reason:
 *                          length`), so this is not the Sarvam trap — but
 *                          `max_tokens` is the documented one and the one the
 *                          window probes were measured with.
 *  - supportsDeveloperRole **false.** `role: "developer"` → HTTP **422**
 *                          `{"code":"upstream_request_rejected","message":"Unprocessable
 *                          Entity"}`; the same body with `role: "system"` → 200.
 *                          The detected default is true, and the upstream's own
 *                          explanation is not relayed, so without this flag the
 *                          user gets a bare 422.
 *  - supportsReasoningEffort **false.** The docs forbid reasoning parameters and
 *                          measurement shows they are accepted and ignored, so
 *                          sending one could only mislead.
 *  - supportsStore         **false.** `store` is not in the docs; it was measured
 *                          accepted-and-ignored (`store: false` + `service_tier:
 *                          "auto"` → 200). pi sends `store: false` whenever this
 *                          flag is on (`buildParams`, `:585`), so leaving the
 *                          detected default would put an undocumented field on
 *                          every request.
 *  - supportsLongCacheRetention **false.** No cache parameter is documented, and
 *                          this is the flag that would make pi send
 *                          `prompt_cache_key` / `prompt_cache_retention: "24h"`
 *                          (`:576-580`).
 *  - supportsUsageInStreaming / supportsFinishReason **true** (both detected true
 *                          and both verified: usage arrives in the final chunk
 *                          with and without `stream_options.include_usage`, and
 *                          `finish_reason` arrives in-stream).
 *  - supportsStrictMode    **false** (the detected default). `strict: true` in a
 *                          tool definition was accepted with 200, but "accepted"
 *                          is not "honoured" and the docs do not mention strict
 *                          schemas; `structured_outputs` is advertised in the
 *                          listing but was not probed.
 *  - requiresToolResultName / requiresAssistantAfterToolResult **false**, both
 *                          measured: a tool result with no `name` round-tripped
 *                          (finish_reason `stop`), a **blank** tool result
 *                          (`content: ""`) was accepted with 200, and a user turn
 *                          directly after a tool result was accepted.
 *  - requiresThinkingAsText **false.** Reasoning arrives in its own
 *                          `reasoning_content` field, which pi-ai parses into
 *                          thinking blocks on its own (`:400-424`), so no
 *                          `<thinking>` wrapping is wanted.
 *  - requiresReasoningContentOnAssistantMessages **false.** Replaying an
 *                          assistant message with `reasoning_content` was
 *                          accepted, and so was one without it.
 *  - supportsMidConvoSystemMessages **false** (default). A leading `system`
 *                          message works; a mid-conversation one was not probed.
 */
export const CHAT_COMPAT: OpenAICompletionsCompat = {
  maxTokensField: "max_tokens",
  supportsDeveloperRole: false,
  supportsReasoningEffort: false,
  supportsStore: false,
  supportsLongCacheRetention: false,
  supportsStrictMode: false,
  supportsUsageInStreaming: true,
  supportsFinishReason: true,
  requiresToolResultName: false,
  requiresAssistantAfterToolResult: false,
  requiresThinkingAsText: false,
  requiresReasoningContentOnAssistantMessages: false,
  supportsMidConvoSystemMessages: false,
  supportsOpenAIGrammarTools: false,
};

export type TokenPlanModel = Model<GatewayApi>;

export function entryToModel(entry: CatalogEntry, baseUrl: string, rate: number): TokenPlanModel {
  return {
    id: entry.id,
    name: entry.name,
    api: "openai-completions",
    provider: PROVIDER_ID,
    baseUrl,
    // No thinking control exists, so no levels are offered and no reasoning
    // parameter is sent. pi still renders the reasoning the model produces:
    // `reasoning_content` is parsed into thinking blocks regardless of this
    // flag (pi-ai 1.1.0 dist/api/openai-completions.js:400-424).
    reasoning: false,
    input: entry.input,
    cost: toCost(entry.ink, rate),
    contextWindow: entry.contextWindow,
    maxTokens: entry.maxTokens,
    compat: { ...CHAT_COMPAT },
  };
}

export function buildModels(baseUrl: string, rate: number = inkPerUsd()): TokenPlanModel[] {
  return CATALOG.map((entry) => entryToModel(entry, baseUrl, rate));
}

/**
 * Conservative shape for an id this build has never seen — `GET /v1/models` is
 * key-scoped and the platform adds models during the beta, so unknown ids are
 * expected. Cost stays zero (never invent a price), and the window is the
 * smallest the catalog has seen so compaction fires early rather than the
 * request dying on an upstream limit.
 */
export const UNKNOWN_MODEL_DEFAULTS = {
  contextWindow: 196_608,
  maxTokens: PUBLISHED_MAX_TOKENS,
} as const;

/** Family guessers, keyed on the id prefixes actually seen in the listing.
 *  A guess is only used when the live listing carries no number for the model. */
export function guessContext(id: string): number {
  if (/^(glm-|minimax-|deepseek-)/i.test(id)) return 1_048_576;
  if (/^(intern-|agents-|atria-|kimi-|qwen)/i.test(id)) return 262_144;
  return UNKNOWN_MODEL_DEFAULTS.contextWindow;
}

export function unknownModelToModel(
  id: string,
  baseUrl: string,
  contextWindow: number = UNKNOWN_MODEL_DEFAULTS.contextWindow,
  input: ("text" | "image")[] = ["text"],
): TokenPlanModel {
  const model = entryToModel(
    {
      id,
      name: id,
      contextWindow,
      maxTokens: UNKNOWN_MODEL_DEFAULTS.maxTokens,
      input,
      ink: { hit: 0, miss: 0, out: 0 },
      limitedTimeFree: false,
      surfaces: { chatCompletions: true, responses: false, anthropicMessages: false },
    },
    baseUrl,
    0,
  );
  // Pin the object so tests can identity-compare against ZERO_COST: an unknown
  // id must never carry a price, not even a converted zero.
  model.cost = { ...ZERO_COST };
  return model;
}
