/**
 * Curated catalog for 书生·端砚 TokenPlan (Intern InkStone), Shanghai AI
 * Laboratory — `https://discovery-api.intern-ai.org.cn/v1`.
 *
 * Data provenance. Every number below came from one of three sources, and the
 * source is named in the entry:
 *
 *   docs     research/tokenplan-doc/quick-start/04-model-limits-and-pricing.md
 *            (the platform's own markdown, mirrored from its CDN on 2026-10-08)
 *   listing  GET /v1/models, 2026-10-08 — an OpenRouter-style schema
 *            (`schema_version: "2.4"`) with `input_modalities`,
 *            `output_modalities[].supported_parameters` and `capacity`.
 *            Snapshots: research/probes/2026-10-08-*.json
 *   measured a live probe on 2026-10-08, recorded in
 *            research/probes/ledger-2026-10-08.json
 *
 * Where docs and listing disagree, **measurement won**, and the disagreement is
 * recorded in the entry rather than silently resolved. Three disagreements were
 * found and all three were settled by probing:
 *
 *   Atria-Dawn-Preview window   listing 524288, docs 262144, measured cap
 *                               ∈ [196608, 262144) — see the entry.
 *   deepseek-v4-pro-0813 image  docs 文本、图像; listing text only; measured:
 *                               an image part is accepted with HTTP 200 and
 *                               *silently dropped* — the model answers "this
 *                               model doesn't accept multimodal input".
 *   deepseek-v4-flash-0731      listing modalities are `["text","文本"]` — a
 *                               duplicated text entry, the second in Chinese.
 *                               A gateway data bug; handled in discovery.ts.
 *
 * What is deliberately NOT here:
 *   - The other two wire surfaces (`/v1/responses`, `/v1/messages`) both exist
 *     and both work — they are simply not registered. See README § Surfaces.
 *   - Non-chat modalities: the gateway has none. `/v1/embeddings`,
 *     `/v1/images/generations`, `/v1/audio/*`, `/v1/rerank`, `/v1/files`,
 *     `/v1/batches` and `/v1/completions` all answer with the gateway's
 *     route-absent 404 (a bare 19-byte `404 page not found`, no JSON envelope)
 *     — measured 2026-10-08.
 *   - Any thinking/reasoning control. The docs forbid the parameters and
 *     measurement shows all five spellings are accepted and ignored.
 */

/**
 * The two wire shapes this plugin can serve. Which one a model gets is decided in
 * `models.ts` (`resolveApi`), from `SurfaceSupport.responses` and the operator's
 * `TOKENPLAN_INTERN_AI_SURFACE` preference.
 */
export type GatewayApi = "openai-completions" | "openai-responses";

/**
 * Prices in **墨点 (ink dots) per million tokens** — the platform's own unit.
 *
 * There is no published 墨点→CNY or 墨点→USD rate anywhere (the docs publish
 * only the token formula; third-party blogs guess 1 墨点 ≈ 20 M or ≈ 50 M tokens
 * and cite nothing). pi's `ModelCost` is USD per million tokens, so these
 * numbers cannot be handed to pi without inventing an exchange rate. They are
 * kept in the native unit and used for: the README price table, and the 墨点
 * ledger that `live/check.ts` prints. See `models.ts` for what pi gets instead.
 */
export interface InkPrice {
  /** Cache-hit input, 墨点/M tokens. */
  hit: number;
  /** Cache-miss input, 墨点/M tokens. The docs bill input at this rate whenever
   *  the upstream cannot distinguish a hit, which is the common case. */
  miss: number;
  /** Output, 墨点/M tokens. Reasoning tokens bill as output. */
  out: number;
}

/**
 * Which wire surfaces are live for the model.
 *
 * Documented in `quick-start/04-model-limits-and-pricing.md` and then **measured
 * on 2026-10-09** across all ten models × all three surfaces
 * (`research/probes/surface-matrix-2026-10-09.json`, 33 calls, 0.006073 墨点):
 * the docs and the gateway agree exactly. Chat Completions and Anthropic Messages
 * answer 200 for all ten; Responses answers 200 for seven and
 * `404 model_not_available` for the other three, with a message that names the
 * reason — `"intern-s2 does not support openai_responses protocol"` — and survives
 * a 20 s retry, so it is a real per-surface entitlement and not the transient 404
 * this gateway also produces (see errors.ts).
 *
 * Kept in the catalog because the README prints it and because a future build may
 * register `/v1/responses`; nothing here changes what this plugin sends today.
 */
export interface SurfaceSupport {
  chatCompletions: boolean;
  responses: boolean;
  anthropicMessages: boolean;
}

export interface CatalogEntry {
  /** Exact model id — case-sensitive. `Atria-Dawn-Preview` and `Agents-A1` are
   *  capitalised; the rest are lowercase. A wrong id answers 404
   *  `model_not_available`, and that same code also arrives for transient
   *  upstream states, so id typos are not the only cause (see errors.ts). */
  id: string;
  /** Display name as the listing spells it (`name`), which is localised for the
   *  lab's own models: `intern-s2` → 书生-S2. */
  name: string;
  /** Window pi compacts against. See each entry for how it was established. */
  contextWindow: number;
  /** `max_tokens` pi sends. NOT the model's output ceiling — see the note on
   *  the first entry; every entry uses the same value for the same reason. */
  maxTokens: number;
  input: ("text" | "image")[];
  ink: InkPrice;
  /** True while the model is priced 0/0/0. The platform calls this 限时免费
   *  (limited-time free) and publishes no end date, so this is a *status*, not a
   *  promise — it is dated wherever it is printed. */
  limitedTimeFree: boolean;
  surfaces: SurfaceSupport;
  /** Free-text caveat for the README; pi's `Model` has no notes field. */
  note?: string;
}

/**
 * `max_tokens` published for every model.
 *
 * The gateway enforces two separate limits, both measured on 2026-10-08:
 *
 *  1. `max_tokens ≤ contextWindow` — checked by the gateway itself. At
 *     window+1 every model answers `400 invalid_request_error` with
 *     `"max output tokens exceed the model's context limit"` (Atria answers
 *     `404 model_not_available` instead — see its entry).
 *  2. `prompt + max_tokens ≤ contextWindow` — checked by the *upstream channel*,
 *     so the wording is the upstream's. Measured on qwen3.8-27b:
 *     `400 upstream_request_rejected` / `"This model's maximum context length is
 *     262144 tokens. However, you requested 262144 output tokens and your prompt
 *     contains 3 tokens..."`.
 *
 * pi sends `max_tokens = model.maxTokens` and compacts at
 * `contextWindow − reserveTokens` (default 16384: `SETTINGS_DEFAULTS.compaction`,
 * `dist/core/settings-defaults.js:10`, compared by `shouldCompact`,
 * `dist/core/compaction/compaction.js:173-176`, pi 1.4.0). Publishing 16384 makes
 * the two agree: at the compaction boundary the prompt is `window − 16384` and the
 * sum is exactly `window`, so limit 2 is never tripped by a session that pi is
 * managing. Publishing the model's real ceiling instead would make pi's own
 * requests fail upstream the moment the prompt carried a single token.
 *
 * pi 1.4.0 narrowed what `reserveTokens` does without changing this arithmetic:
 * it now only decides *when* compaction starts, because `generateSummary()`
 * ignores the parameter and a summary request goes out with the model's output
 * limit — for this catalog the same 16384. A compaction summary is therefore
 * bounded by exactly the rule above, like every other request pi builds here.
 *
 * 16384 is also enough output room for these models' reasoning: they are forced
 * thinkers (see `NO_THINKING_CONTROL`), and reasoning tokens come out of
 * `max_tokens`. Measured: intern-s2 spent 279 characters of `reasoning_content`
 * before a one-line tool call, and answered a colour question in 198 output
 * tokens. A 4096-style cap would truncate real answers.
 */
export const PUBLISHED_MAX_TOKENS = 16_384;

/**
 * The Responses route's output floor, measured 2026-10-08: `max_output_tokens: 8`
 * → `400 invalid_request_error` `"field `max_output_tokens` must be at least 16"`.
 *
 * pi clamps to the same number itself — `OPENAI_RESPONSES_MIN_OUTPUT_TOKENS = 16`,
 * applied as `Math.max(options.maxTokens, 16)` in `buildParams`
 * (`pi-ai/dist/api/openai-responses.js:17,249`, pi-ai 1.1.0) — so a pi-driven
 * request cannot trip it. Recorded because it is the one place where this
 * gateway's limit and pi's built-in floor coincide, and because a hand-written
 * probe (or a future pi that drops the clamp) would hit the 400 otherwise. The
 * chat route has **no** such floor: `max_tokens: 1` was measured accepted.
 */
export const RESPONSES_MIN_OUTPUT_TOKENS = 16;

/**
 * There is no thinking control on this gateway, and that is measured, not
 * assumed. `api-reference/01-overview.md` states 不支持通过请求参数开启、关闭或调整模型思考强度
 * ("the thinking level cannot be enabled, disabled or adjusted by request
 * parameter"), and the Responses/Anthropic pages repeat it naming `reasoning`,
 * `reasoning.effort`, `thinking`, `thinking.budget_tokens` and
 * `output_config.effort`, with 请不要传入这类参数 ("do not send them").
 *
 * Probed 2026-10-08 on intern-s2 (`max_tokens: 8`, `"say ok"`): all five
 * spellings — `reasoning_effort`, `reasoning:{effort}`, `enable_thinking:false`,
 * `thinking:{type,budget_tokens}`, `chat_template_kwargs:{enable_thinking}` —
 * returned **HTTP 200 and were ignored**. Every one of them burned the whole
 * 8-token budget on `reasoning_content` and returned no answer.
 *
 * So the models think whenever they want, and no request can change that. That
 * makes `reasoning: false` the only honest catalog value: pi then offers no
 * thinking levels (a control that does nothing is a lie in the picker) and sends
 * no thinking parameter. pi still *shows* the reasoning, because pi-ai's
 * completions adapter parses `reasoning_content` into thinking blocks regardless
 * of `model.reasoning` (`dist/api/openai-completions.js:400-424` streaming,
 * `:1005-1010` on replay, pi-ai 1.1.0).
 */
export const NO_THINKING_CONTROL = true;

export const CATALOG: readonly CatalogEntry[] = [
  {
    id: "intern-s2",
    name: "书生-S2",
    // listing 262144 = docs 256K, and measured: max_tokens 262144 accepted,
    // 262145 → 400 "max output tokens exceed the model's context limit".
    contextWindow: 262_144,
    maxTokens: PUBLISHED_MAX_TOKENS,
    // Vision *proven*, not just accepted: asked for the colour of a small PNG,
    // answered "Red" (2026-10-08, 198 output tokens, 0 墨点).
    input: ["text", "image"],
    ink: { hit: 0, miss: 0, out: 0 },
    limitedTimeFree: true,
    surfaces: { chatCompletions: true, responses: false, anthropicMessages: true },
    note:
      "Forced thinker: with max_tokens 8 the whole budget went to reasoning_content and " +
      "content came back null. Answered a tool call at max_tokens 512 (86 output tokens, " +
      "finish_reason tool_calls). Anthropic Messages surface verified too (returns native " +
      "`thinking` content blocks).",
  },
  {
    id: "Agents-A1",
    name: "Agents-A1",
    // listing 262144 = docs 256K; 262145 → 400 (measured 2026-10-08).
    contextWindow: 262_144,
    maxTokens: PUBLISHED_MAX_TOKENS,
    input: ["text", "image"],
    ink: { hit: 0, miss: 0, out: 0 },
    limitedTimeFree: true,
    // Responses was `false` here until 2026-11-03, when the same id answered
    // `POST /v1/responses` with 200 (`output` items, `max_output_tokens` ≥ 16).
    // The earlier reading came from one 404 that this gateway also uses for an
    // output-cap overshoot — do not conclude either way from a single call.
    surfaces: { chatCompletions: true, responses: true, anthropicMessages: true },
    note: "Forced thinker, same shape as intern-s2. Streaming verified (deltas + [DONE] + usage). Responses verified 2026-11-03.",
  },
  {
    id: "Atria-Dawn-Preview",
    name: "Atria-Dawn-Preview",
    // The one window the sources disagree about, and the disagreement is not
    // resolvable from either document:
    //   listing  524288   (`max_context_length` and `max_tokens.max`)
    //   docs     262144   ("256K")
    //   measured 196608 accepted (streamed to a normal stop), 262144 → **404
    //            model_not_available** "Atria-Dawn-Preview is not supported by
    //            TokenPlan", 524289 → the same 404.
    // So the enforced cap sits in [196608, 262144) and the listing's 524288 is
    // unreachable. Published value = the highest measured-accepted one: an
    // optimistic window means pi overfills and the request dies with a 404 that
    // does not even say "too long", while a conservative one only compacts early.
    contextWindow: 196_608,
    maxTokens: PUBLISHED_MAX_TOKENS,
    // Text only: listing and docs agree, and no image part was sent to it.
    input: ["text"],
    ink: { hit: 0, miss: 0, out: 0 },
    limitedTimeFree: true,
    // The only free model the docs list for Responses, and Responses was
    // verified on it (200, `output` carrying a `reasoning` item plus an
    // `output_text` item, `usage.output_tokens_details.reasoning_tokens: 12`).
    surfaces: { chatCompletions: true, responses: true, anthropicMessages: true },
    note:
      "Least forced-thinking of the three free models: answered \"ok\" inside 8 output tokens. " +
      "Its over-cap error is a 404 model_not_available rather than a 400, so an output-cap " +
      "problem on this model reads like a delisted model — do not conclude either from one call.",
  },
  {
    id: "Atria-Dawn",
    name: "Atria-Dawn",
    // Listing value, NOT measured: `max_context_length` and `max_tokens.max`
    // both say 524288. Unlike Atria-Dawn-Preview (enforced cap below 262144,
    // 404 on overshoot) this one was not pushed to its limit, so the number
    // here is the published one and may be optimistic.
    contextWindow: 524_288,
    maxTokens: PUBLISHED_MAX_TOKENS,
    input: ["text"],
    ink: { hit: 0, miss: 0, out: 0 },
    limitedTimeFree: true,
    surfaces: { chatCompletions: true, responses: true, anthropicMessages: true },
    note: "Answered 200 on both surfaces 2026-11-03 with no ink spent; window is the listing's claim, not a measurement.",
  },
  {
    id: "Sage-A1.5",
    name: "Sage-A1.5",
    contextWindow: 524_288,
    maxTokens: PUBLISHED_MAX_TOKENS,
    // Listing says `text,image`; no image part was sent, so that is the
    // listing's claim like the window above.
    input: ["text", "image"],
    ink: { hit: 0, miss: 0, out: 0 },
    limitedTimeFree: true,
    surfaces: { chatCompletions: true, responses: true, anthropicMessages: true },
    note: "Forced thinker: the whole `max_tokens: 32` went to `reasoning_content` and `content` came back empty. Responses answered 200 on 2026-11-03.",
  },
  {
    id: "deepseek-v4.1-flash-1017",
    name: "DeepSeek-V4.1-Flash-1017",
    contextWindow: 1_048_576,
    maxTokens: PUBLISHED_MAX_TOKENS,
    input: ["text", "image"],
    // Listing advertises `reasoning` among the parameters; the model itself was
    // never billed here (429 quota_exceeded, no ink on this account), so the
    // price and the surface flags are the listing's claims.
    ink: { hit: 0.02, miss: 1, out: 4 },
    limitedTimeFree: false,
    surfaces: { chatCompletions: true, responses: true, anthropicMessages: true },
    note: "Newer Flash on the same 1M window. Not billable on this account (429 quota_exceeded 2026-11-03), so nothing beyond the listing is measured.",
  },
  {
    id: "deepseek-v4-flash-0731",
    name: "DeepSeek-V4-Flash-0731",
    // listing 1048576 = docs 1M; 1048577 → 400 (measured 2026-10-08).
    contextWindow: 1_048_576,
    maxTokens: PUBLISHED_MAX_TOKENS,
    // Text only. The listing's `input_modalities` for this model is
    // `["text","文本"]` — the same modality twice, the second spelled in
    // Chinese. Neither says image, and the docs say 文本 only. discovery.ts
    // treats a non-`image` modality type as text so this row cannot be
    // misread as an extra capability.
    input: ["text"],
    ink: { hit: 0.02, miss: 1, out: 4 },
    limitedTimeFree: false,
    surfaces: { chatCompletions: true, responses: true, anthropicMessages: true },
    note: "Counts the same 5-word prompt as 88 input tokens where intern-s2 counts 15 — each upstream has its own tokenizer.",
  },
  {
    id: "deepseek-v4-flash-vision",
    name: "DeepSeek-V4-Flash-Vision",
    contextWindow: 1_048_576,
    maxTokens: PUBLISHED_MAX_TOKENS,
    // Vision proven by understanding: answered "red" for the test PNG with no
    // `detail` field in the image part (2026-10-08, 0.000535 墨点).
    input: ["text", "image"],
    ink: { hit: 0.02, miss: 1, out: 4 },
    limitedTimeFree: false,
    surfaces: { chatCompletions: true, responses: true, anthropicMessages: true },
  },
  {
    id: "deepseek-v4-pro-0813",
    name: "DeepSeek-V4-Pro-0813",
    contextWindow: 1_048_576,
    maxTokens: PUBLISHED_MAX_TOKENS,
    // **Docs say 文本、图像 here; the listing says text only; the model settles
    // it.** Probed 2026-10-08 with the same PNG that intern-s2 and
    // deepseek-v4-flash-vision both described correctly: HTTP 200, the image
    // part silently dropped, and 512 output tokens of reasoning ending in
    // "attachment omitted, model does not accept multimodal input. We cannot
    // see ima…". Cost 0.007452 墨点. A 200 is not evidence a modality was
    // consumed — the control (same probe, two models that answered) is what
    // makes this a finding rather than a broken image.
    input: ["text"],
    ink: { hit: 0.15, miss: 4.5, out: 13.5 },
    limitedTimeFree: false,
    surfaces: { chatCompletions: true, responses: true, anthropicMessages: true },
    note: "Docs/listing contradiction on image input, resolved by measurement against the docs.",
  },
  {
    id: "glm-5.3",
    name: "GLM-5.3",
    contextWindow: 1_048_576,
    maxTokens: PUBLISHED_MAX_TOKENS,
    // Text only (listing + docs agree) and confirmed by behaviour: given an
    // image part it answered "I'm unable to see the image—this model doesn't
    // accept multim…" with HTTP 200 (2026-10-08, 0.008112 墨点).
    input: ["text"],
    ink: { hit: 2, miss: 8, out: 28 },
    limitedTimeFree: false,
    surfaces: { chatCompletions: true, responses: true, anthropicMessages: true },
    note:
      "Dearest model on the gateway (28 墨点/M output) and the least thinking-hungry: it " +
      "answered \"ok\" inside an 8-token budget where the lab's own models spent all 8 on reasoning.",
  },
  {
    id: "kimi-k2.6",
    name: "Kimi-K2.6",
    contextWindow: 262_144,
    maxTokens: PUBLISHED_MAX_TOKENS,
    input: ["text", "image"],
    ink: { hit: 1.1, miss: 6.5, out: 27 },
    limitedTimeFree: false,
    surfaces: { chatCompletions: true, responses: true, anthropicMessages: true },
    note: "Image input from listing + docs; not individually probed (would cost 墨点 and adds nothing the two proven vision models do not already establish).",
  },
  {
    id: "minimax-m3",
    name: "MiniMax-M3",
    contextWindow: 1_048_576,
    maxTokens: PUBLISHED_MAX_TOKENS,
    input: ["text"],
    ink: { hit: 0.42, miss: 2.1, out: 8.4 },
    limitedTimeFree: false,
    surfaces: { chatCompletions: true, responses: true, anthropicMessages: true },
    note: "Counted the same 5-word prompt as 181 input tokens — the widest tokenizer spread measured on this gateway (13…181 for one prompt).",
  },
  {
    id: "qwen3.8-27b",
    name: "Qwen3.8-27B",
    contextWindow: 262_144,
    maxTokens: PUBLISHED_MAX_TOKENS,
    input: ["text", "image"],
    ink: { hit: 0.1, miss: 0.8, out: 2.7 },
    limitedTimeFree: false,
    // No Responses support per the docs, and measured 2026-10-09: 404
    // "qwen3.8-27b does not support openai_responses protocol", twice with a 20 s
    // gap. Chat Completions and Anthropic Messages both answer 200.
    surfaces: { chatCompletions: true, responses: false, anthropicMessages: true },
    note:
      "Cheapest third-party model here. Its upstream enforces prompt+max_tokens ≤ window and " +
      "answers in OpenAI's own wording, which pi's overflow patterns already recognise — unlike " +
      "the gateway's own overflow text (see errors.ts).",
  },
];

export const CATALOG_BY_ID: ReadonlyMap<string, CatalogEntry> = new Map(
  CATALOG.map((entry) => [entry.id, entry]),
);

/** Ids priced 0/0/0 as of the catalog date. Printed with that date attached:
 *  限时免费 has no published end date, so "free" is a snapshot, not a property. */
export const LIMITED_TIME_FREE_IDS: readonly string[] = CATALOG.filter((e) => e.limitedTimeFree).map(
  (e) => e.id,
);

/**
 * 墨点 a call implies, at the catalog rates.
 *
 * Input is billed at the cache-**miss** rate unless `cacheRead` tokens are
 * reported: `quick-start/04-model-limits-and-pricing.md` says an upstream that
 * cannot distinguish hit from miss bills everything as miss, and the chat route
 * was measured returning `prompt_tokens_details.cached_tokens: 0` for two
 * identical back-to-back prompts. So miss is both the documented default and the
 * conservative bound. Returns null for an id outside the catalog (never guess a
 * price — see `unknownModelToModel`).
 */
export function inkCost(
  id: string,
  tokens: { input: number; output: number; cacheRead?: number },
): number | null {
  const entry = CATALOG_BY_ID.get(id);
  if (!entry) return null;
  const hit = Math.min(tokens.cacheRead ?? 0, tokens.input);
  const miss = Math.max(0, tokens.input - hit);
  return (
    (hit / 1e6) * entry.ink.hit +
    (miss / 1e6) * entry.ink.miss +
    (tokens.output / 1e6) * entry.ink.out
  );
}
