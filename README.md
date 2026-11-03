# pi-tokenplan-intern-ai

书生·端砚 **TokenPlan** (Intern InkStone, Shanghai AI Laboratory) as a first-class
provider for [pi](https://pi.dev).

Thirteen chat models behind one OpenAI-compatible gateway, billed in **墨点 (ink
dots)** rather than any fiat currency, with **no thinking control at all**, and an
error layer that separates the two very different conditions this gateway reports
as HTTP 429.

```
provider id   tokenplan-intern-ai
base URL      https://discovery-api.intern-ai.org.cn/v1     (OpenAI-compatible)
api key       TOKENPLAN_INTERN_AI_API_KEY  or  TOKENPLAN_API_KEY  or  /login
surfaces      POST /v1/responses         for 11 models (preferred)
              POST /v1/chat/completions  for the 2 that Responses does not serve
              (TOKENPLAN_INTERN_AI_SURFACE=chat moves all thirteen back)
models        13, five of them 0 墨点 as of 2026-11-03
built against pi 1.1.0 / pi-ai 1.1.0, re-verified on pi 1.4.0 / pi-ai 1.4.0 and on
pi 1.5.0 / pi-ai 1.5.0 (2026-11-03), Node v26.10.0
```

Not to be confused with the other things called "Token Plan": Alibaba Bailian,
Tencent TokenHub and qianwenai all sell products under that name, with different
base URLs, key formats and error codes. pi itself ships `qwen-token-plan`, plus the
three regional `xiaomi-token-plan-{cn,ams,sgp}` providers — Xiaomi's, whose 1.4.0
default-model change to `mimo-v2.6-pro` touches no id in this catalog. Hence
the deliberately long provider id, and the platform's own OpenClaw guide making
the same choice (`tokenplan-intern`).

## Install

```bash
pi install /path/to/pi-tokenplan-intern-ai     # or: git+https://github.com/RarogCmex/pi-tokenplan-intern-ai
/login tokenplan-intern-ai                     # or export TOKENPLAN_API_KEY=sk-…
pi --list-models | grep tokenplan
```

`/login` validates the key before saving it, using `GET /v1/models` — a call the
platform documents as free (调用该接口不扣减墨点额度) and which was measured
returning 200 with a key and 401 without one. So a dead key is caught at zero
cost, and an *unreachable* gateway produces a "saved unverified" warning rather
than a rejection: a hiccup must not make a good key look bad.

Keys are created in the console (个人中心 → TokenPlan → API Key) and shown in full
once. Up to 10 per account, **all sharing one 墨点 balance and one merged RPM/TPM
budget** — a second key adds isolation, not throughput.

## Models

Windows are what the gateway enforces, not what a document claims; see
`catalog.ts` for the per-entry provenance and the three places where measurement
overruled a source. Prices are **墨点 per million tokens**, three rates each
(cache-hit input / cache-miss input / output), copied from the platform's own
price table on 2026-10-08.

| id | name | window | max_tokens | input | 墨点 hit/miss/out | Responses | Anthropic |
|---|---|---:|---:|---|---:|:--:|:--:|
| `intern-s2` | 书生-S2 | 262 144 | 16 384 | text, image | **0 / 0 / 0** 限时免费 | — | ✔ |
| `Agents-A1` | Agents-A1 | 262 144 | 16 384 | text, image | **0 / 0 / 0** 限时免费 | ✔ | ✔ |
| `Atria-Dawn-Preview` | Atria-Dawn-Preview | 196 608 † | 16 384 | text | **0 / 0 / 0** 限时免费 | ✔ | ✔ |
| `Atria-Dawn` | Atria-Dawn | 524 288 § | 16 384 | text | **0 / 0 / 0** 限时免费 | ✔ | ✔ |
| `Sage-A1.5` | Sage-A1.5 | 524 288 § | 16 384 | text, image | **0 / 0 / 0** 限时免费 | ✔ | ✔ |
| `deepseek-v4.1-flash-1017` | DeepSeek-V4.1-Flash-1017 | 1 048 576 | 16 384 | text, image | 0.02 / 1 / 4 § | ✔ | ✔ |
| `deepseek-v4-flash-0731` | DeepSeek-V4-Flash-0731 | 1 048 576 | 16 384 | text | 0.02 / 1 / 4 | ✔ | ✔ |
| `deepseek-v4-flash-vision` | DeepSeek-V4-Flash-Vision | 1 048 576 | 16 384 | text, image | 0.02 / 1 / 4 | ✔ | ✔ |
| `deepseek-v4-pro-0813` | DeepSeek-V4-Pro-0813 | 1 048 576 | 16 384 | text ‡ | 0.15 / 4.5 / 13.5 | ✔ | ✔ |
| `glm-5.3` | GLM-5.3 | 1 048 576 | 16 384 | text | 2 / 8 / 28 | ✔ | ✔ |
| `kimi-k2.6` | Kimi-K2.6 | 262 144 | 16 384 | text, image | 1.1 / 6.5 / 27 | ✔ | ✔ |
| `minimax-m3` | MiniMax-M3 | 1 048 576 | 16 384 | text | 0.42 / 2.1 / 8.4 | ✔ | ✔ |
| `qwen3.8-27b` | Qwen3.8-27B | 262 144 | 16 384 | text, image | 0.1 / 0.8 / 2.7 | — | ✔ |

† measured, not documented: the listing claims 524 288 and the docs 262 144, but
`max_tokens: 262144` is **rejected** for this model (with a 404 — see below) while
196 608 is accepted. Published value = highest measured-accepted.
‡ the docs claim image input for `deepseek-v4-pro-0813`; the listing does not, and
the model settled it — see "Silent failures" below.
§ listing value, not measured (the three ids added on 2026-11-03): `Atria-Dawn` and
`Sage-A1.5` publish 524 288 and were never pushed to their limit, and
`deepseek-v4.1-flash-1017` was never billed on this account (`429 quota_exceeded`).
Treat these three rows as the gateway's claim, not as measurement.

`Responses` / `Anthropic` columns were documented by the platform and then
**measured per model on 2026-10-09** (`research/probes/surface-matrix-2026-10-09.json`);
the two agree except for `Agents-A1`, which answered `404 "… does not support
openai_responses protocol"` on 2026-10-09 and **`200` on 2026-11-03** — the 404
that the platform also uses for an output-cap overshoot, so one call is not
evidence either way. **Served on**: Responses for the eleven marked ✔, Chat
Completions for the two marked — (`intern-s2` and `qwen3.8-27b`). The Anthropic
column is measured but not served (see Surfaces).

One measurement artifact worth knowing before reading anything into that matrix: at
the 16-token floor most models return only reasoning — Responses answers
`status: "incomplete"` with `output: [reasoning]` and no message item, and
Anthropic answers `stop_reason: "max_tokens"` with `content: [thinking]`. That is
the forced-thinker budget being eaten (T27 in the pitfalls catalog), not a surface
failure; `Atria-Dawn-Preview` and `deepseek-v4-pro-0813` both reached
`completed`/`end_turn` with visible text at the same cap.

The catalog is the baseline; `GET /v1/models` is layered on top at refresh time,
**additively and for unknown ids only**, so a model the platform adds during the
beta appears without a plugin release, while a listing error cannot overwrite a
measured value. The overlay reads the gateway's OpenRouter-style listing
(`schema_version: "2.4"`) and takes each unknown model's window and modalities
from it. A failed, unauthenticated or empty listing leaves the baseline
untouched — the picker never empties because the gateway had a bad minute.

### Why `max_tokens` is 16 384 and not the model's ceiling

The gateway enforces two limits, both measured on 2026-10-08:

1. `max_tokens ≤ contextWindow` — its own check. At `window + 1` all thirteen models
   answer `400 "max output tokens exceed the model's context limit"`.
2. `prompt + max_tokens ≤ contextWindow` — the *upstream's* check, in the
   upstream's words (measured on qwen3.8-27b: `"This model's maximum context
   length is 262144 tokens. However, you requested 262144 output tokens and your
   prompt contains 317 characters…"`).

pi sends `max_tokens = model.maxTokens` and compacts at `contextWindow −
reserveTokens` (default 16 384). Publishing 16 384 makes the two agree exactly at
the compaction boundary; publishing the real ceiling would make pi's own requests
fail upstream as soon as the prompt carried a token. Since pi 1.4.0
`reserveTokens` only decides *when* compaction starts — `generateSummary()`
ignores it and a summary request goes out with the model's output limit, which
here is the same 16 384 — so the arithmetic covers compaction summaries too.

16 384 is also enough room for the reasoning these models do — see below.

## Why Responses is the preferred surface

The operator's call, and the measurements support it — though not for the reason it
is usually given:

- **Cache accounting actually works there.** Same pi, same session, same class of
  prompt: on Responses `usage` came back `input: 0, output: 3, cacheRead: 2959` —
  the whole system prompt a cache hit — while on Chat Completions the equivalent
  turn reported `input: 3108, cacheRead: 0`, and two identical chat prompts back to
  back both reported `prompt_tokens_details.cached_tokens: 0`. On the paid models
  that is the difference between the hit and miss rates in the table above: 2 vs 8
  墨点/M for GLM-5.3, 0.15 vs 4.5 for DeepSeek-V4-Pro — 4× to 30× on input for an
  agent re-sending a long prefix every turn. (Caveat, documented by the platform:
  when an upstream cannot tell hit from miss it bills everything as miss, so this is
  "reported and billed as cached where the upstream supports it", not a guarantee.)
- **Structured, item-scoped deltas.** pi's Responses path consumes typed events —
  `response.output_item.added/done`, `response.output_text.delta`,
  `response.function_call_arguments.delta/done`, `response.reasoning_text.delta`,
  `response.reasoning_summary_text.delta`, `response.refusal.delta` — so a client
  knows which item and which field changed. Chat Completions gives untyped
  `choices[0].delta` blobs to infer from.
- **Explicit terminal states.** `response.completed` / `response.incomplete` (with
  `incomplete_details.reason`) / `response.failed` (with an error object) instead of
  "the socket closed". This matters *specifically here*: the platform documents that
  on the chat surface it neither rewrites in-stream errors nor injects
  `data: [DONE]` — both are left to whichever upstream model happens to serve the
  call.
- **A richer compat surface in pi** (`OpenAIResponsesCompat`, ten flags) and it is
  where OpenAI-side features land first.
- **Not yet: transport.** A WebSocket transport exists in pi-ai, but only in
  `openai-codex-responses.js` (the ChatGPT/Codex subscription path — 53 references);
  `openai-responses.js` has none and streams SSE over HTTP, which is also what this
  gateway documents (`text/event-stream`). So the efficiency case for a third-party
  `/v1/responses` gateway is the four points above, not the transport. If WebSocket
  support spreads to generic Responses adapters, this plugin gets it by re-linking,
  not by changing code.
- **Also not available here: server-side state.** `previous_response_id` is
  documented to 404, so the transcript is re-sent every turn as with chat. pi never
  emits that field, which is what makes a stateless Responses gateway usable without
  a payload hook.

Two consequences of serving a mixed catalog, both worth knowing:

- **`status: "incomplete"` is not a failure.** At a small output cap most of these
  forced thinkers return `output: [reasoning]` with no message item and
  `incomplete_details.reason` set; the same on the Anthropic surface is
  `stop_reason: "max_tokens"` with `content: [thinking]`. Measured 2026-10-09: five
  of the seven Responses models did this at 16 tokens, while `Atria-Dawn-Preview`
  and `deepseek-v4-pro-0813` reached `completed` with visible text — the control
  that makes the other five readable.
- **Switching surfaces mid-session can carry foreign ids.** Responses tool calls
  arrive as `function_call` items with their own id shape; if a session moves from a
  Responses model to a Chat Completions model, those ids get replayed into a chat
  body (pitfalls T18). Not observed failing here, not asserted to work either —
  recorded as unverified.

Set `TOKENPLAN_INTERN_AI_SURFACE=chat` to move all thirteen models back to Chat
Completions without an edit. Unknown ids from the live overlay always go to Chat
Completions, whichever way the preference points: the listing does not say which
surfaces a model serves, and chat is the one all thirteen share.

## There is no thinking control, and that is measured

`api-reference/01-overview.md`: 不支持通过请求参数开启、关闭或调整模型思考强度 — the
thinking level cannot be enabled, disabled or adjusted by request parameter. The
Responses and Anthropic pages repeat it, naming `reasoning`, `reasoning.effort`,
`thinking`, `thinking.budget_tokens` and `output_config.effort`, and add 请不要传入
这类参数 ("do not send them").

Probed 2026-10-08 on `intern-s2`: **all five spellings return HTTP 200 and are
ignored.** Each one burned the entire 8-token budget on `reasoning_content` and
returned no answer. So:

- `reasoning: false` on every model. pi then offers no thinking levels — a control
  that does nothing is a lie in the picker — and emits no reasoning parameter.
- pi still *shows* the reasoning: pi-ai's completions adapter parses
  `reasoning_content` into thinking blocks regardless of `model.reasoning`
  (`dist/api/openai-completions.js:400-424` streaming, `:1005-1010` on replay,
  verified in pi-ai 1.1.0).
- `test/wire-format.test.ts` asserts the stronger property: for **all thirteen models ×
  all seven thinking states**, the request bytes are identical and contain none of
  the forbidden fields — 16 on both surfaces, plus 3 more on chat
  (`max_completion_tokens`, `store`, `prompt_cache_key`) and 2 more on Responses
  (`max_tokens`, `messages`). This matters because the gateway's silence is total —
  a forbidden field produces no error, no log line and no symptom.

The practical consequence for users: these models think first, and reasoning shares
`max_tokens`. A turn capped at 64 tokens returns an empty answer with
`finish_reason: length` (measured, `live/check.ts` E). That is not a bug in the
plugin and cannot be turned off; it is why the catalog publishes 16 384.

## Currency: 墨点 has no exchange rate, so pi gets zeros

The platform bills in 墨点 and publishes three rates per model in 墨点/M tokens,
with the formula

```
墨点 = cacheHit/1e6 × P_hit + cacheMiss/1e6 × P_miss + output/1e6 × P_out
```

It publishes **no 墨点→CNY or 墨点→USD rate anywhere.** Third-party blogs guess
(1 墨点 ≈ 20 M tokens, or ≈ 50 M tokens, on different pages) and cite nothing, so
neither number is usable. pi's `ModelCost` is USD per million tokens, and handing
it the 墨点 figures would print "$28.00 per M output" for GLM-5.3 — not a
conversion, a fabrication. So:

- pi gets `cost: {input: 0, output: 0, cacheRead: 0, cacheWrite: 0}` and reports
  $0.00, which reads as "this plugin does not know the price".
- The 墨点 rates live in `catalog.ts`, are printed above, and are what
  `live/check.ts` ledgers in — the unit the account is actually denominated in.
- An operator who has a rate they trust can set `TOKENPLAN_INK_PER_USD=0.25`;
  `toCost()` then converts, keeping cache-hit and cache-miss apart. There is
  deliberately no default.
- `cacheWrite` is 0 because no cache-write rate is published.

**No balance API exists for a model key.** Measured: the console's
`/api/tokenplan/v1/{credits/balance,usage/summary,models}` answer
`401 {"msgCode":"A0211","msg":"user token expired"}` to the `sk-` key — they want
an SSO session. So the plugin cannot self-report spend; the console (个人中心 →
墨点余额 / 用量查询) is the only view, which is exactly what the quota error says.

Cache accounting does work: pi-ai maps the gateway's
`prompt_tokens_details.cached_tokens` onto `usage.cacheRead`
(`dist/api/openai-completions.js:1165`). Measured, the chat route reported
`cached_tokens: 0` for two identical prompts back to back, while the Responses
route reported 17 on a first call — caching is implicit and upstream-dependent.
`promptCache` is therefore **not declared**: declaring it makes pi send extra
cache-warming requests, which are billed.

## Surfaces — what is used, what exists, what is absent

The gateway serves exactly four paths. Each row carries its own date and source,
because "we didn't look" and "we looked and it isn't there" are different claims.

| surface | state | evidence |
|---|---|---|
| `POST /v1/chat/completions` | **in use** — for the two models Responses does not serve | measured 2026-10-08: streaming, tools, images, usage, `finish_reason`, `[DONE]` |
| `GET /v1/models` (+ `GET /v1/models/{id}`) | **in use** for discovery and key validation | measured 2026-10-08; documented free. The per-id GET returns a byte-identical entry |
| `POST /v1/responses` | **in use — the preferred surface**, for the 11 models that serve it | measured 2026-10-09 on the ten then listed: 200 for the seven the docs list, `404 model_not_available` with `"… does not support openai_responses protocol"` for `intern-s2` and `qwen3.8-27b` (and for `Agents-A1` until 2026-11-03, when the same id answered 200 — see the note below) (each retried after 20 s, so not the transient 404). Then driven through pi's own adapter, live: `output` carrying `reasoning` and/or `message` items, `status: completed`, tools round-tripping as `function_call` items, `usage.output_tokens_details.reasoning_tokens` and `input_tokens_details.cached_tokens`. Stateless (`previous_response_id` → 404) and floored (`max_output_tokens` ≥ 16, measured 400 — pi clamps to the same 16) |
| `POST /v1/messages` | **exists, live for all 13, deliberately not registered** | measured 2026-10-09 on the ten then listed, with `x-api-key` + `anthropic-version: 2023-06-01`: 200 everywhere, native `thinking` / `text` content blocks, `stop_reason`, cache token fields. pi has an Anthropic adapter, so this is a real option — but a second provider id for the same key and models buys nothing today and doubles the error surface |
| `/v1/completions`, `/v1/embeddings`, `/v1/images/generations`, `/v1/audio/{transcriptions,speech}`, `/v1/rerank`, `/v1/files`, `/v1/batches`, `/v1/key`, `/v1/credits`, `/v1/pricing` | **checked and absent** as of 2026-10-08 | each answers the gateway's route-absent shape: 19 bytes of `text/plain` `404 page not found`, no JSON envelope. There are no non-chat modalities to leave out — the gateway has none |
| `/api/v1/…`, `/v1/v1/…`, `/`, `/health`, `/version` | **checked and absent** as of 2026-10-08 | same 19-byte 404. One blog claims the OpenAI base is `…/v1/v1`; measured false |
| `?page=`, `?limit=`, `?category=` on the listing | **checked, ignored** as of 2026-10-08 | identical 10 570-byte body for all three; there is no pagination to handle |
| streaming error injection on Chat Completions | **documented, not investigated** | the docs say TokenPlan neither rewrites in-stream errors nor injects `data: [DONE]` on this surface, leaving both to the upstream model. Measured for intern-s2 only: `[DONE]` and `usage` both arrive. What the other nine upstreams do at failure time was not probed |
| image/audio *output*, embeddings, batch | **not investigated** | not the goal of a coding-agent provider plugin, and no route exists to investigate |

## Silent failures this plugin exists to prevent

Three things on this gateway return HTTP 200 while doing nothing. None of them is
visible in a status code, which is why each is pinned by a test.

1. **Thinking parameters are accepted and ignored.** See above. `test/wire-format.test.ts`
   proves none of them reaches the wire.
2. **An image sent to a text-only model is dropped, not rejected.** Measured on
   `deepseek-v4-pro-0813` (2026-10-08, 0.007452 墨点): HTTP 200, 512 output tokens,
   and the reasoning says *"attachment omitted, model does not accept multimodal
   input. We cannot see ima…"*. The platform's own model table claims 文本、图像 for
   that id, so the docs would have produced a catalog entry that lies. Two controls
   make this a finding rather than a broken probe: the same PNG was described
   correctly ("Red") by `intern-s2` and by `deepseek-v4-flash-vision`. Through pi
   this cannot happen at all — the adapter replaces an image part with a text
   placeholder for a model whose catalog entry has no image input, which
   `test/wire-format.test.ts` asserts for all thirteen models.
3. **`404 model_not_available` does not only mean "no such model".** Measured on
   `Atria-Dawn-Preview`: four consecutive 404s while the model stayed listed in
   `GET /v1/models` and answered 200 on both chat and Responses minutes before and
   after. On that same model, an over-cap `max_tokens` also produces this 404
   instead of a 400. The rewrite therefore names all three possibilities (typo,
   entitlement, transient channel) instead of asserting one.

Two more that are loud but misleading:

- **A 429 whose `error.type` is `invalid_request_error`.** The measured cluster
  throttle arrives as `429 {"code":"upstream_request_rejected","message":"Cluster
  RPM rate limit exceeded.","type":"invalid_request_error"}`. Anything keying on
  `type` would treat a transient throttle as a permanent client error. It is also
  a *cluster* limit, so it can arrive well below the account's own RPM and is not
  necessarily caused by this session.
- **`422 {"code":"upstream_request_rejected","message":"Unprocessable Entity"}`** —
  the upstream's actual explanation is not relayed. The measured cause was a
  `developer`-role message; the fix is `compat.supportsDeveloperRole: false`, not
  a payload rewrite. HTTP 422 is not in the platform's documented status table,
  and `upstream_request_rejected` is not in its error-code table, so the documented
  tables are incomplete — treat them as a floor, not a ceiling.

## Error layer

pi flattens a rejection to `<status>: <inner error json>`. Two consequences, both
measured:

- The gateway's top-level **`request_id` is dropped** by the SDK's error unwrap,
  while the inner `trace_id` survives. The platform's support process asks for
  `request_id`, so every rewrite quotes the `trace_id` that *is* still available
  and says which one support wants.
- A non-JSON body arrives differently: `404 404 page not found` for a route that
  does not exist (the classic wrong-base-URL mistake — the OpenAI-compatible base
  ends in `/v1`, the Anthropic one does not), and `405 status code (no body)` for a
  method the route does not allow. Both are rewritten into something that names the
  four real paths.

The rewrites, in dispatch order:

| condition | what pi does by default | what the rewrite does |
|---|---|---|
| `400 "estimated input tokens exceed the model's context limit"` | **not** recognised as overflow (measured) → the session dies | prefixed `context_length_exceeded:` so pi compacts and retries |
| `400 "This model's maximum context length is N tokens…"` (upstream wording) | already recognised (measured) | left alone |
| `429 quota_exceeded` | **retryable** (measured) → pi hammers an empty balance | non-retryable, names the console, offers the 0-墨点 models |
| `429` cluster/account rate limit | retryable (measured, correctly) | stays retryable, explains that no `x-ratelimit-*` or `Retry-After` exists to read |
| `400 "max output tokens exceed the model's context limit"` | not overflow (correct) | explained as a cap/reserve misconfiguration — compaction cannot fix it |
| `401 invalid_api_key`, `403 api_key_disabled / user_disabled / whitelist_required` | non-retryable, opaque | actionable: console, `/login`, env vars, and the distinction from quota |
| `404 model_not_available` | non-retryable, opaque | names the three causes, including the transient one |
| `404`/`405` with no envelope | opaque | names the four real paths and the `/v1` rule |
| `upstream_request_rejected` with only an HTTP reason phrase | opaque | says the upstream's reason was not relayed, and what the one measured cause was |

Why the quota rewrite has to *say* "quota exceeded" with a space: pi's
non-retryable pattern list contains that literal phrase
(`pi-ai/dist/utils/retry.js:4-22`), the gateway's code is `quota_exceeded` with an
underscore, and `429` is on the retryable list — so the underscored code falls
through to "retry". Non-retryable is checked first, so adding the space-separated
phrase is sufficient. The same list is why the throttle rewrite must never contain
it.

Every rewrite is idempotent, guarded on this gateway's own codes and wordings (a
different provider's identical-looking message is untouched — asserted against
another gateway's recorded body), and asserted against pi's **real**
`isContextOverflow` / `isRetryableAssistantError`, before and after.

One ordering fact shapes the `turn_end` half: pi applies a `message_end`
replacement **in place on the stored message**
(`pi-coding-agent/dist/core/agent-session.js:883-896`, 1.4.0), so `turn_end` reads
the *rewrite*, not the raw body. Substring-matching the rewrite mislabels cases,
because both the auth and the throttle rewrites quote `quota_exceeded` in order to
contrast themselves with it — a first version of this plugin classified both as
"empty balance", and only a test that drives the two hooks in pi's real order caught
it. The kind is now decided once at `message_end` from the raw body and carried by
object identity (pitfalls P51).

## What is verified, and how

Statement of the tool, per the house convention: **typecheck with `tsc`
7.1.0-dev.20260823.1 against pi 1.1.0 types; the offline suite (`node --test
--import ./test/no-network.ts`) green; the live harness (`node live/check.ts`)
run against the real gateway on 2026-10-08 and again on 2026-10-09 after the
Responses surface was added, all checks passing both times; and the extension
loaded in a real pi process on both surfaces.** No claim is made about any other pi
version, and none is made about the Anthropic surface beyond "it answers 200 for the ten
models listed on 2026-10-09".

Re-verified **offline** on pi 1.4.0 / pi-ai 1.4.0 (2026-10-22, `tsc`
7.1.0-dev.20260823.1, `@types/node` 26.6.5): typecheck clean against the linked
1.4.0 packages, the offline suite green at 213 tests, and the extension loaded in a
real pi 1.4.0 process — `pi --offline -ne -e ./index.ts --list-models` with a dead
key and an isolated `PI_CODING_AGENT_DIR` lists the same ten models the catalog held then, with the same
windows, `max-out` 16.4K and `thinking no`, so registration and the catalog survive
the host update with no network and no 墨点 spent. `live/check.ts` was **not**
re-run: its generating checks spend 墨点 from a beta grant that cannot be topped up,
and "0 墨点" is a measured property of the three 限时免费 models as of 2026-10-08,
not a standing promise. Every gateway number above therefore remains the
2026-10-08/09 one, and this re-verification claims the host side only.

Re-verified **offline** on pi 1.5.0 / pi-ai 1.5.0 (2026-11-03, `tsc` 5.9.3,
`@types/node` 26.6.5): typecheck clean against the linked 1.5.0 packages, the
offline suite green at 213 tests, and the extension loaded in a real pi 1.5.0
process — `pi --offline -ne -e ./index.ts --list-models` with a dead key and an
isolated `PI_CODING_AGENT_DIR` lists the same thirteen models with the same windows
and `thinking no`. `live/check.ts` was not re-run: its generating checks spend
墨点 from a beta grant that cannot be topped up. The one real 1.5.0 break was
fixed: pi-ai 1.5.0 no longer re-exports TypeBox, so `Type` is imported from
`typebox` (linked from the host by `scripts/link-pi.mjs`) in `live/check.ts` and
`test/wire-format.test.ts`; the test assertions are unchanged. What 1.5.0 does
and does not reach this package: the package `CHANGELOG.md` is adopted (first
release, read by default from the root); the pi-schema tool-argument validation
and coercion contract does not apply (this package registers no tools);
`keyHint()`/`keyText()` need a custom tool renderer (none); `blocked` on
`ctx.ui.custom()` needs an inline custom UI (`/login` uses `ui.select`/
`ui.input`); `pi.exec()` is never called; `Usage.cost.totalFromProvider` and
`responseModel` are filled by the host runtime; GPT-6.1 Terra, models.dev v2 and
the changed defaults are host catalogs; MCP OAuth client registration does not
apply.

The 1.2.0 → 1.4.0 changelog delta, walked against this code:

- **1.4.0 — `generateSummary()`/`generateSummaryWithUsage()` ignore
  `reserveTokens`**, and `compaction.reserveTokens` now only decides *when*
  compaction starts. This catalog's `maxTokens` argument rests on that setting, so
  it was re-derived against 1.4.0 instead of assumed: the trigger is still
  `contextTokens > contextWindow − reserveTokens` (16 384 by default), and a summary
  request goes out with `max_tokens = model.maxTokens` — the same 16 384 every
  other request here carries, so `prompt + max_tokens` stays inside the window on
  the compaction path as well. Recorded in § Why `max_tokens` is 16 384 and in
  `PUBLISHED_MAX_TOKENS`.
- **1.4.0 — the Xiaomi Token Plan default moved to `mimo-v2.6-pro`**
  (`mimo-v2.5-pro` left pi's catalog). That is
  `xiaomi-token-plan-{cn,ams,sgp}`, a different gateway: no id in this catalog is
  Xiaomi's and none changed here. The disambiguation note at the top now names
  those providers so the next reader does not have to re-derive it.
- **Checked and not touched.** No `before_agent_start` handler, so neither the 1.2.0
  union on `messageType` nor the busy-while-starting rules (`ctx.isIdle()`,
  `pi.sendUserMessage()` requiring `deliverAs`) apply; no `before_provider_headers`,
  so the 1.4.0 move of attribution headers into pi-ai's client identity does not
  either; the experimental stack 1.2.0 removed (`./client`, `@earendil-works/pi-client`,
  `pi-protocol`, `pi-server`, `chord`) was never imported; the plugin ships no
  theme, `settings.json` or `models.json`, so the 1.2.0 `$schema` publication has
  nothing to attach to; `kimi-coding`'s mandatory `/v1` (1.3.0) and the
  Copilot/NVIDIA default moves (1.4.0) are other providers. The imports that do
  exist were re-resolved by hand on 1.4.0: the bare `@earendil-works/pi-ai`
  specifier in `index.ts` (the loader still aliases it to the compat entrypoint)
  and the two `*.lazy` subpaths plus `getAgentDir` in `live/check.ts`.
  Line citations name the pi version they were read from; of the ones 1.4.0 moved,
  the two that carry weight — `_replaceMessageInPlace` and the `reserveTokens`
  default — are re-cited to 1.4.0, and the rest are covered by tests that drive
  pi-ai's real adapters rather than by a line number.

Recon and probes, 2026-10-08 and 2026-10-09, one account, one key:

| | |
|---|---|
| calls made | 166 ledgered (96 recon + 37 live-harness + 33 surface matrix), plus 6 unledgered calls from `research/responses-live.ts` and ~8 real-pi turns, all on 0-墨点 models |
| accepted (2xx) | 99 |
| rejected before inference | 67 |
| **total spend** | **0.025383 墨点** (≈0.25% of a 10-墨点 grant) — unchanged by the Responses work and by every re-run since, all of which ran on 0-墨点 models |
| per model | glm-5.3 0.010528 · deepseek-v4-pro-0813 0.008887 · minimax-m3 0.001991 · kimi-k2.6 0.001850 · deepseek-v4-flash-vision 0.001111 · deepseek-v4-flash-0731 0.000568 · qwen3.8-27b 0.000448 · intern-s2 / Agents-A1 / Atria-Dawn-Preview 0.000000 |
| dates | recon, live harness and docs mirror 2026-10-08; surface matrix, Responses payload probe and Responses live checks 2026-10-09 |
| evidence | `research/probes/ledger-2026-10-08.json` (recon, 96 calls), `ledger-2026-10-09.json` (surface matrix, 33), `live-ledger-2026-10-08.json` (17), `live-ledger-2026-10-09.json` (10), `surface-matrix-2026-10-09.json` |
| raw bodies | `research/probes/2026-10-08-*.json` (listing + all ten per-model GETs) |
| platform docs | `research/tokenplan-doc/` — 19 markdown files mirrored from the CDN URLs hardcoded in the console SPA bundle |
| recon notes | `research/RECON-2026-10-08.md` |

Everything the plugin claims about the gateway is either in that ledger or in the
mirrored docs, and every error body the tests use was **generated from the ledger**
(`research/extract-fixtures.mjs` → `test/fixtures.ts`), so no fixture is a
hand-written approximation. Bodies that could not be observed without emptying the
account are in a separate, clearly labelled section of that file.

Live checks (`npm run live`) — A–I passing on 2026-10-08, re-run with the two
Responses checks (J, F2) added on 2026-10-09, all passing both times:

```
A   GET /v1/models accepts the key and still covers the catalog      (free)
B   the key-validity oracle: impossible id → 404, bad key → 401      (free)
C   max_tokens above the window is refused, not called overflow      (free)
D   an over-window prompt is refused, and the rewrite is what makes
    pi compact — with the control showing pi does not recognise it
    raw                                                              (free)
E   a streaming turn through pi's completions adapter, 0-墨点 model    (0 墨点)
J   a streaming turn through pi's RESPONSES adapter on
    Atria-Dawn-Preview: `input`, `max_output_tokens` ≥ 16, no
    forbidden field, cache-hit usage reported                        (0 墨点)
F   a tool round-trip on chat: stopReason toolUse, real JSON args    (0 墨点)
F2  a tool round-trip on Responses: flat tool schema,
    function_call items                                              (0 墨点)
G   quota_exceeded classification, against the documented body — not
    verifiable live without emptying the account                     (no call)
H   a bad key becomes a readable, non-retryable sentence             (free)
I   the cheapest paid model answers, and the 墨点 math matches        (0.000136 墨点)
    → skipped unless LIVE_ALLOW_PAID=1
```

Both surfaces are driven through **pi's own adapters**, not raw HTTP, so the check
exercises the model objects and compat flags the plugin actually ships. Check J also
asserts what pi emits unconditionally on the Responses route and this gateway does
not document — `store: false` always, `prompt_cache_key` whenever a session id
exists — because both were sent to the live route on a 0-墨点 model first
(`research/responses-live.ts`, 2026-10-09: HTTP 200, `status: completed`, each
field also sent in isolation as a control). That is why they are asserted *present*
rather than stripped by a payload hook.

Cost bounds in the harness, all client-side, because no rejection is guaranteed:
`max_tokens` ≤ `LIVE_MAX_TOKENS` (64; 512 for the tool check, because a forced
thinker needs room to finish reasoning first), an output-character ceiling that
aborts the stream (`LIVE_MAX_CHARS`, 4000), a wall clock (`LIVE_TIMEOUT_MS`,
90 s), `maxRetries: 0` so a probe cannot silently double, and a cumulative 墨点
budget (`LIVE_INK_BUDGET`, 0.05) computed from the published rates that stops the
whole run. Generation is confined to the three 0-墨点 models unless
`LIVE_ALLOW_PAID=1`.

### Verified in a real pi process

Recorded 2026-10-08 on pi 1.1.0, installed with `pi install <this directory>` into
an isolated `PI_CODING_AGENT_DIR=/tmp/pi-tp` (the real `~/.pi/agent/auth.json`
sha256 was compared before and after: unchanged). All calls on 0-墨点 models.

- **`pi --list-models`** lists all ten under `tokenplan-intern-ai/…`, with
  `context` 262.1K / 196.6K / 1.0M as catalogued, `max-out` 16.4K, `thinking` **no**
  for every model, and `images` yes for exactly the five image-capable ids.
- **`pi -p --model tokenplan-intern-ai/intern-s2 "Reply with exactly: ok"`**
  answered `ok` in 9.2 s. In `--mode json` the assistant message carries
  `content: [thinking, text]` with `thinkingSignature: "reasoning_content"`,
  `stopReason: stop`, `usage.input: 3104 / output: 32`, and `cost` all zeros — so
  the reasoning is visible to the user even though `reasoning: false`, and the
  currency policy shows up as the intended "$0.00, unknown price".
- **A tool-using agent turn completed**: asked to read a file with the `read`
  tool, the model called it and reported the exact contents — on **both** surfaces
  (`intern-s2` on chat, `Atria-Dawn-Preview` on Responses; the Responses turn was
  re-run on 2026-10-09 after that surface was added).
- **A Responses model reports `api: "openai-responses"` in its own messages**:
  `pi -p --mode json --model tokenplan-intern-ai/Atria-Dawn-Preview` returned
  `api: openai-responses`, `stopReason: stop`, `usage {input: 0, output: 3,
  cacheRead: 2959}`, while the same run against `intern-s2` returned
  `api: openai-completions` and `cacheRead: 0`. That pair is the cache-accounting
  measurement quoted in "Why Responses is the preferred surface".
- **The error path in print mode** printed the full rewritten auth sentence —
  including the console link, the `/login` instruction and the `trace_id` — and
  `pi -p` still printed it. (A `turn_end` entry appended after an errored
  assistant message makes `pi -p` print *nothing at all*, which is why the
  persistent helper is gated on `ctx.hasUI`; that gate is asserted in
  `test/entry.test.ts`.)
- **Without a key, the provider is invisible**: the same install in the same
  isolated dir listed **zero** `tokenplan-intern-ai` models until a key was in the
  environment. pi hides unauthenticated providers, so "the plugin didn't load" and
  "no key configured" look identical from the outside.
- One pi behaviour worth knowing, not fixable here: `--model
  tokenplan-intern-ai/intern-s2:high` is **accepted silently** and changes
  nothing. There is no thinking control to set, and pi does not refuse the suffix.

### Not verified

- `429 quota_exceeded` and its `Retry-After` behaviour — needs an empty balance.
- The other nine models' over-window *prompt* wording (only intern-s2's gateway-level
  one and qwen3.8-27b's upstream-level one were measured). Both are handled; a
  third wording would not be.
- Actual RPM/TPM numbers. The listing's `capacity` rows (2 000–30 000 requests/min,
  ~5·10⁹ prompt tokens/min) are server-side headroom, not the user's budget: the
  docs put those in the console, and the measured cluster 429 arrived after four
  calls in ~30 s.
- Cache behaviour beyond the two `cached_tokens` observations above.
- `structured_outputs` / `response_format`: advertised in the listing, never probed.
- Image input on `kimi-k2.6` and `qwen3.8-27b` (claimed by both listing and docs;
  not probed, since two models already proved the mechanism and a third would only
  spend 墨点).

## Non-goals for 0.1.x

Each of these is a decision with a reason, not an oversight:

- **No entitlement filtering (`filterModels`).** The listing is key-scoped, so a
  key without a model would see it in the picker and get a 404. Not implemented
  because the measured key sees all ten, and because a filter driven by a listing
  that can transiently disagree with the chat route (measured: the Atria 404
  window) risks hiding models that work. If a real key with partial entitlement
  shows up, the modelverse grant-cache pattern is the way to add it.
- **No `before_provider_request` payload hook**, on either surface. Every shape pi
  1.1.0 produces was probed and accepted: user turns as parts arrays, blank tool
  results (pi replaces them with `(no tool output)` anyway), tool results without
  `name`, a user turn directly after a tool result, replayed assistant messages
  carrying `reasoning_content`, image parts **without** `detail` (which the docs call
  required and measurement says is not), and on Responses a `system`-role input item
  rather than `instructions`, plus the unsuppressible `store: false` and
  `prompt_cache_key`. `test/entry.test.ts` asserts the hook is absent, so adding one
  has to be a deliberate act.
- **No Anthropic Messages registration**, although it is live for all ten models
  (measured 2026-10-09). Responses now covers the seven models that have it and
  Chat Completions the other three, so a third surface would add a second key
  header convention (`x-api-key` + `anthropic-version`), a second error envelope
  with no `error.code`, and a second streaming dialect — for no capability the other
  two do not already serve. If a future need appears (a model served *only* on
  Messages), `pi-modelverse` is the pattern for three surfaces on one key.
- **No cache declaration, no transport layer, no key pool, no i18n, no persisted
  stores.** One key, one surface, one shared balance — a pool would add nothing
  (RPM/TPM are merged per account) and a transport layer has no failure to fix yet.
- **No CI, no npm publication.** This repo is a local install for now.

## Environment variables

All optional; the plugin works with just a key.

| variable | default | what it does |
|---|---|---|
| `TOKENPLAN_INTERN_AI_API_KEY` | — | the key, first choice |
| `TOKENPLAN_API_KEY` | — | the key, as the platform's own docs name it. Checked second, so a key exported for another tool is picked up |
| `TOKENPLAN_INTERN_AI_BASE_URL` | `https://discovery-api.intern-ai.org.cn/v1` | endpoint override for a proxy or mirror. Must end in `/v1` — the bare host is the *Anthropic* base, and the mistake produces a bare text 404 that the error layer explains |
| `TOKENPLAN_INTERN_AI_SURFACE` | `responses` | `chat` moves all ten models back to Chat Completions without an edit |
| `TOKENPLAN_INK_PER_USD` | unset → cost 0 | USD per 1 墨点, for pi's cost display. No default on purpose: the platform publishes no rate |
| `LIVE_MAX_TOKENS` / `LIVE_MAX_CHARS` / `LIVE_TIMEOUT_MS` / `LIVE_INK_BUDGET` | 64 / 4000 / 90000 / 0.05 | `live/check.ts` bounds: output cap, the client-side kill-switch ceiling, the wall clock, and the cumulative 墨点 budget that stops the run |
| `LIVE_ALLOW_PAID` | unset | `1` enables check I (a paid model) and lets `turn()` generate on any model, not just the 0-墨点 three |

A key stored by `/login tokenplan-intern-ai` outranks both env vars (pi's own
resolution order), which matters when testing error paths: a stored good key
silently wins over an exported bad one, so test the error path in a clean
`PI_CODING_AGENT_DIR` or with `--api-key`.

## Development

```bash
node scripts/link-pi.mjs      # link the global pi's own packages into node_modules (not committed)
npm run typecheck             # tsc -p tsconfig.json
npm test                      # node --test --import ./test/no-network.ts
npm run check                 # both
npm run live                  # live/check.ts against the real gateway (needs a key)
```

`scripts/link-pi.mjs` finds the global pi install and symlinks
`@earendil-works/pi-coding-agent`, `@earendil-works/pi-ai` and `@types/node`.
`node_modules/` is machine-specific and gitignored. `tsconfig.json` mirrors pi's
loader alias for the bare `@earendil-works/pi-ai` specifier, and
`test/no-network.ts` mirrors it for `node --test` **and** replaces `globalThis.fetch`
with a thrower, so "offline tests" is a property of the suite rather than a claim
about it.

Layout, and the rule that makes it testable — everything except `index.ts` loads
under plain Node:

```
index.ts      the only pi-runtime-coupled file: two hooks + registerProvider
provider.ts   createProvider assembly, /login with a free validation call, checkKey
catalog.ts    pure data: ids, windows, 墨点 rates, surfaces, provenance
models.ts     catalog → pi Model: currency policy, compat flags, unknown-model defaults
discovery.ts  the live overlay: parses the OpenRouter-style listing, never throws
errors.ts     the rewrites, keyed on this gateway's own codes and wordings
test/         offline suite + fixtures generated from recorded bodies
live/check.ts the bounded live harness, with its own ledger
research/     evidence: docs mirror, probe ledgers, recon notes, the probe harness
```

Two host notes, because the ground moves: `pi` in PATH resolved to the **nvm**
prefix (1.1.0) while `~/.local` held **1.0.4** during this build — always print
which prefix resolved before believing a green run. And pi 1.1.0 bundles
`@types/node` 26.6.4 (1.4.0 bundles 26.6.5), where `assert.ok(cond, maybeString)`
no longer typechecks; the suite avoids that shape.

## Sources

- Platform docs, mirrored in `research/tokenplan-doc/` (fetched 2026-10-08 from
  `https://cdn-static.openxlab.org.cn/magic-maker/action-static/tokenplan-doc/…`;
  the URLs are hardcoded in the console SPA bundle at
  `https://discovery.intern-ai.org.cn/token-plan-static/`). The Docusaurus help
  site answers 200 for every path including `/docs/llms.txt`, so its sitemap was
  the way in — and it covers the workbench, not this API.
- 书生·端砚 announcement (Shanghai AI Lab, 2026-09-13): beta terms, monthly free
  tokens, contact `tokenplan@pjlab.org.cn`.
- pi-ai 1.1.0 `dist/api/openai-completions.js`, `dist/utils/retry.js`,
  `dist/utils/overflow.js`, `dist/models.d.ts`; pi-coding-agent 1.1.0
  `dist/core/settings-manager.js`. Re-read on 1.4.0 (same files, shifted line
  numbers; the settings defaults moved to `dist/core/settings-defaults.js` and the
  compaction trigger to `dist/core/compaction/compaction.js`) — citations in this
  README and in the code name the version they were taken from, and the behaviour
  behind each is what the offline suite asserts against the linked packages.

## License

MIT — see [LICENSE](LICENSE).
