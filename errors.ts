/**
 * Error rewrites for the TokenPlan gateway.
 *
 * pi's users meet this plugin mostly through its failures, and this gateway fails
 * in ways pi cannot interpret on its own. Everything here was measured on
 * 2026-10-08 by feeding the *recorded* bodies in `test/fixtures.ts` through
 * pi-ai's real adapter (`research/error-shapes.ts` prints the before/after); the
 * strings below are the strings pi actually composes.
 *
 * What pi makes of a rejection, measured:
 *
 *   - An OpenAI-shaped envelope survives as `<status>: <inner error JSON>`. The
 *     SDK unwraps `error` and re-serialises it, so **the top-level `request_id`
 *     is dropped** while the inner `trace_id` survives. The platform's support
 *     process asks for `request_id`
 *     (`api-reference/06-errors-and-headers.md`), so every rewrite here quotes the
 *     `trace_id` that *is* still available and says which one support wants.
 *   - A non-JSON body arrives as `<status> <text>` (measured: `404 404 page not
 *     found` for a route that does not exist) or `<status> status code (no body)`
 *     (measured: `405` on `POST /v1/models`).
 *
 * Two classifiers decide what a rewrite may do, and both are pi's, not ours:
 *
 *   `isContextOverflow`  matches a fixed pattern list (`pi-ai/dist/utils/overflow.js`).
 *                        The gateway's own overflow wording is **not** in it:
 *                        measured `overflow=false` for "estimated input tokens
 *                        exceed the model's context limit". Prefixing
 *                        `context_length_exceeded:` makes the generic pattern
 *                        match, so pi compacts and retries instead of dying.
 *                        (The *upstream* wording for the same condition —
 *                        "This model's maximum context length is 262144 tokens…"
 *                        — was measured `overflow=true` already, so it is left
 *                        alone.)
 *   `isRetryableAssistantError`  two pattern lists, non-retryable checked first
 *                        (`pi-ai/dist/utils/retry.js:4-22,192-194`). The
 *                        non-retryable list contains the literal
 *                        `quota exceeded` — with a **space**. This gateway's
 *                        exhausted-balance code is `quota_exceeded` — with an
 *                        **underscore** — which does not match it, while the
 *                        retryable list contains `429`, which the flattened
 *                        message does. Measured result: **`retryable=true` for an
 *                        exhausted 墨点 balance**, i.e. pi would keep retrying a
 *                        dead account. `clarifyQuotaError` exists to put the
 *                        space-separated phrase into the message.
 *
 * Rules every rewrite here follows:
 *   1. Idempotent — rewriting an already-rewritten message returns null.
 *   2. Narrow — guarded on the gateway's own codes/wording, never on a bare
 *      status, so a different provider's error cannot be rewritten.
 *   3. Classifier-safe — a rewrite never turns a non-retryable error retryable,
 *      never makes a rate limit look like an overflow (which would trigger
 *      compaction on a throttle), and keeps `quota exceeded` out of every message
 *      that *should* be retried.
 *   4. Evidence-preserving — the `trace_id` survives into the rewritten text.
 */

import { CONSOLE_URL, DOCS_URL, PROVIDER_ID } from "./models.ts";

/** Parsed shape of a flattened gateway error. */
export interface GatewayError {
  status: number | null;
  code: string | null;
  type: string | null;
  message: string;
  traceId: string | null;
  /** True when the body was the gateway's JSON envelope; false for the
   *  bare-text and empty-body shapes the gateway also produces. */
  enveloped: boolean;
}

const FLATTENED_JSON = /^(\d{3}):\s*(\{[\s\S]*\})\s*$/;
const FLATTENED_TEXT = /^(\d{3})\s+(?!status code \(no body\))([\s\S]+)$/;
const FLATTENED_EMPTY = /^(\d{3}) status code \(no body\)$/;

/**
 * Undo pi's flattening well enough to key on the gateway's own `code`.
 *
 * Returns null when the message is not this gateway's shape at all, which is what
 * keeps every rewrite below narrow.
 */
export function parseGatewayError(errorMessage: string): GatewayError | null {
  if (typeof errorMessage !== "string" || !errorMessage.trim()) return null;
  const text = errorMessage.trim();

  const json = FLATTENED_JSON.exec(text);
  if (json) {
    const status = Number(json[1]);
    let body: unknown = null;
    try {
      body = JSON.parse(json[2]);
    } catch {
      body = null;
    }
    if (body && typeof body === "object") {
      const err = body as {
        message?: unknown;
        code?: unknown;
        type?: unknown;
        trace_id?: unknown;
      };
      return {
        status,
        code: typeof err.code === "string" ? err.code : null,
        type: typeof err.type === "string" ? err.type : null,
        message: typeof err.message === "string" ? err.message : json[2],
        traceId: typeof err.trace_id === "string" ? err.trace_id : null,
        enveloped: true,
      };
    }
    return { status, code: null, type: null, message: json[2], traceId: null, enveloped: false };
  }

  const empty = FLATTENED_EMPTY.exec(text);
  if (empty) {
    return {
      status: Number(empty[1]),
      code: null,
      type: null,
      message: "",
      traceId: null,
      enveloped: false,
    };
  }

  const plain = FLATTENED_TEXT.exec(text);
  if (plain) {
    return {
      status: Number(plain[1]),
      code: null,
      type: null,
      message: plain[2].trim(),
      traceId: null,
      enveloped: false,
    };
  }
  return null;
}

/** `trace_id` clause, or empty when the gateway did not send one. */
function trace(parsed: GatewayError): string {
  return parsed.traceId
    ? ` Quote trace_id ${parsed.traceId} when reporting it — pi's message no longer carries` +
        " the request_id the platform's support form asks for (the OpenAI SDK unwraps the" +
        " error envelope and drops it)."
    : "";
}

/**
 * True when the message is already one of ours.
 *
 * Every rewrite below starts with `"<provider id>: "`, so this is the single
 * idempotence marker. It replaces six hand-written phrase checks, each of which had
 * to appear verbatim in its own output — and one of them ("was rejected by the
 * gateway") did not, because the 403 branches say "was disabled" instead. That is
 * the drift a shared marker cannot have: the prefix is generated, not remembered.
 */
export function isAlreadyRewritten(errorMessage: string): boolean {
  return typeof errorMessage === "string" && errorMessage.startsWith(`${PROVIDER_ID}: `);
}

// ---------------------------------------------------------------------------
// overflow → auto-compaction
// ---------------------------------------------------------------------------

/**
 * The gateway's own context-overflow wording, which pi does not recognise.
 *
 * Measured 2026-10-08 with a 314 573-token prompt against intern-s2 (262 144
 * window): HTTP 400, `"estimated input tokens exceed the model's context limit"`,
 * rejected before inference → not billed. pi's `isContextOverflow` returns false
 * for it, so without this rewrite the session dies instead of compacting.
 *
 * Deliberately **not** matched: `"max output tokens exceed the model's context
 * limit"` (also measured). That one means `max_tokens` alone is above the window —
 * a configuration error compaction cannot fix, so it gets its own message below.
 * The two are told apart by their subject, not by the shared tail.
 */
const GATEWAY_INPUT_OVERFLOW_RE = /estimated input tokens exceed the model'?s context limit/i;

/** The upstream-channel wording pi already recognises; left untouched so the
 *  rewrite is not applied twice and the original numbers stay readable. */
const UPSTREAM_OVERFLOW_RE = /maximum context length is [\d,]+ tokens/i;

export const OVERFLOW_PREFIX = "context_length_exceeded: ";

/**
 * Prefix the gateway's overflow wording so pi's auto-compaction runs. Returns
 * null when there is nothing to do (not an overflow, already prefixed, or an
 * overflow pi already recognises).
 */
export function normalizeOverflowError(errorMessage: string): string | null {
  if (typeof errorMessage !== "string") return null;
  if (errorMessage.startsWith(OVERFLOW_PREFIX)) return null; // idempotent
  const parsed = parseGatewayError(errorMessage);
  if (!parsed || parsed.status !== 400) return null;
  if (!GATEWAY_INPUT_OVERFLOW_RE.test(parsed.message)) return null;
  if (UPSTREAM_OVERFLOW_RE.test(parsed.message)) return null;
  return `${OVERFLOW_PREFIX}${errorMessage}`;
}

/** True when the message is the *other* context-limit error: `max_tokens` itself
 *  is above the window, which compaction cannot fix. */
export function isMaxTokensOverWindow(errorMessage: string): boolean {
  const parsed = parseGatewayError(errorMessage);
  return (
    !!parsed &&
    parsed.status === 400 &&
    /max output tokens exceed the model'?s context limit/i.test(parsed.message)
  );
}

// ---------------------------------------------------------------------------
// 429: two different conditions that must not be treated alike
// ---------------------------------------------------------------------------

/**
 * Exhausted 墨点 balance: HTTP 429 with `code`/`type` `quota_exceeded`.
 *
 * Documented in `quick-start/06-error-codes.md` (重试建议: 否 — "do not retry") and
 * **not measured**, because forcing it needs an emptied account; the body in
 * `test/fixtures.ts` is assembled from the documented field values. What *was*
 * measured is the consequence: pi classifies that body as retryable, because the
 * non-retryable pattern list contains `quota exceeded` (space) and the code is
 * `quota_exceeded` (underscore), while `429` is on the retryable list.
 *
 * The rewrite therefore has to contain the space-separated phrase. That is not
 * cosmetic — it is the only thing that stops pi from hammering a balance that
 * will not refill until the next monthly grant.
 */
export function isQuotaExhausted(errorMessage: string): boolean {
  const parsed = parseGatewayError(errorMessage);
  if (!parsed) return false;
  if (parsed.code === "quota_exceeded" || parsed.type === "quota_exceeded") return true;
  // Anthropic-route flavour, documented: no `error.code`, `Retry-After: 1`. Not
  // reachable through this plugin (only the OpenAI surface is registered), but
  // cheap to recognise and wrong to ignore if that ever changes.
  return parsed.status === 429 && /insufficient.*(?:quota|墨点)|墨点不足/i.test(parsed.message);
}

export function clarifyQuotaError(errorMessage: string): string | null {
  if (!isQuotaExhausted(errorMessage)) return null;
  if (isAlreadyRewritten(errorMessage)) return null; // idempotent
  const parsed = parseGatewayError(errorMessage)!;
  return (
    `${PROVIDER_ID}: 墨点 quota exceeded — this account's ink-dot balance is empty (HTTP 429 ` +
    "`quota_exceeded`). Retrying cannot help and pi will not: the balance refills only with the " +
    "platform's next grant. There is no balance API for a model key (measured: the console's " +
    "`/api/tokenplan/v1/credits/balance` answers 401 `user token expired` to it), so check the " +
    `balance in the console: ${CONSOLE_URL} (个人中心 → 墨点余额). To keep working now, switch to ` +
    "one of the 限时免费 models — intern-s2, Agents-A1 or Atria-Dawn-Preview were priced 0/0/0 墨点 " +
    `as of 2026-10-08, a status the platform can end without notice.${trace(parsed)}`
  );
}

/**
 * A throttle that *should* be retried.
 *
 * Two shapes, both real:
 *   - measured: HTTP 429, `code: "upstream_request_rejected"`,
 *     `"Cluster RPM rate limit exceeded."`, `type: "invalid_request_error"` — a
 *     **cluster-level** limit, arrived after four calls in ~30 s, and note the
 *     type: a 429 that claims to be an invalid request. Anything keying on
 *     `error.type` would treat a transient throttle as a permanent client error.
 *   - documented: HTTP 429, `code`/`type` `rate_limit_exceeded` — the account's
 *     own RPM/TPM, merged across all of the user's keys.
 *
 * pi already classifies both as retryable (measured `retryable=true`), so this
 * rewrite must not disturb that: it adds the explanation and keeps the phrase
 * "rate limit" in the text, and it never says "quota exceeded".
 */
export function isThrottled(errorMessage: string): boolean {
  const parsed = parseGatewayError(errorMessage);
  if (!parsed || parsed.status !== 429) return false;
  if (isQuotaExhausted(errorMessage)) return false;
  return (
    parsed.code === "rate_limit_exceeded" ||
    parsed.type === "rate_limit_exceeded" ||
    /rate limit|rpm|tpm|too many requests/i.test(parsed.message)
  );
}

export function clarifyThrottleError(errorMessage: string): string | null {
  if (!isThrottled(errorMessage)) return null;
  if (isAlreadyRewritten(errorMessage)) return null; // idempotent
  const parsed = parseGatewayError(errorMessage)!;
  const cluster = /cluster/i.test(parsed.message) || parsed.code === "upstream_request_rejected";
  return (
    `${PROVIDER_ID}: rate limit (HTTP 429${cluster ? ", cluster-level" : ""}) — back off and retry; ` +
    "this one is transient, unlike `quota_exceeded`, which is an empty 墨点 balance and must not be " +
    "retried. The gateway sends no `x-ratelimit-*` headers at all (documented), and no `Retry-After` " +
    "for a rate limit, so there is nothing to read the window off: wait a few seconds and slow the " +
    "caller down. Limits are per *user*, merged across all of the account's keys (up to 10), so a " +
    "second key does not add throughput." +
    (cluster
      ? " This one says 'Cluster RPM', i.e. the shared upstream pool was saturated — it can arrive well below the account's own RPM and is not caused by this session alone."
      : "") +
    trace(parsed)
  );
}

// ---------------------------------------------------------------------------
// auth and entitlement
// ---------------------------------------------------------------------------

const AUTH_CODES = new Set(["invalid_api_key", "api_key_disabled", "user_disabled", "whitelist_required"]);

export function isAuthError(errorMessage: string): boolean {
  const parsed = parseGatewayError(errorMessage);
  if (!parsed) return false;
  if (parsed.code && AUTH_CODES.has(parsed.code)) return true;
  return (
    (parsed.status === 401 || parsed.status === 403) &&
    parsed.enveloped &&
    /invalid api key|api key is disabled|user.*disabled|whitelist/i.test(parsed.message)
  );
}

/**
 * 401/403 → an actionable sentence.
 *
 * Measured: a bad key, an empty key and a truncated real-shape key all answer
 * `401 invalid_api_key` with the same 6-word message, on both `/v1/models` and
 * `/v1/chat/completions`, and auth runs *before* the model lookup (a bad key with
 * a valid model id is still 401, not 404). So "invalid API key" here never means
 * "wrong model" — and it must not be confused with the 429 quota case, which is
 * the other way for a working key to stop working.
 */
export function clarifyAuthError(errorMessage: string): string | null {
  if (!isAuthError(errorMessage)) return null;
  if (isAlreadyRewritten(errorMessage)) return null; // idempotent
  const parsed = parseGatewayError(errorMessage)!;
  const disabled = parsed.code === "api_key_disabled" || parsed.code === "user_disabled";
  const whitelist = parsed.code === "whitelist_required";
  // Every branch quotes the gateway's own code verbatim, and that is load-bearing
  // rather than decorative: pi replaces the finalized message **in place**
  // (agent-session.js `_replaceMessageInPlace`), so `turn_end` sees this rewrite and
  // not the raw body — index.ts keys its persistent entry on the code string. A
  // branch that paraphrased ("the key was disabled") would silently lose its
  // `turn_end` entry, which is exactly the trap recorded as pitfalls P51.
  const code = parsed.code ?? "invalid_api_key";
  const reason = whitelist
    ? `this account is not on the gateway's call whitelist (403 \`${code}\`)`
    : disabled
      ? `the key or the account was disabled in the console (403 \`${code}\`)`
      : `the key was rejected by the gateway (${parsed.status ?? 401} \`${code}\`)`;
  return (
    `${PROVIDER_ID}: ${reason}. An empty 墨点 balance is a *different* error — HTTP 429 ` +
    "`quota_exceeded` — so this is a credential or permission problem, not a billing one. Keys are " +
    "created in the console (个人中心 → TokenPlan → API Key), are shown in full only once, expire, and " +
    `can be revoked there: ${CONSOLE_URL}. Then run \`/login ${PROVIDER_ID}\` or set ` +
    "`TOKENPLAN_INTERN_AI_API_KEY` (or the platform's own `TOKENPLAN_API_KEY`). Paste the key without " +
    "trailing whitespace: it is trimmed for you, but a truncated one looks exactly like a revoked " +
    `one.${trace(parsed)}`
  );
}

/**
 * 404 `model_not_available` — "模型不存在或无调用权限", and measured to be
 * ambiguous in three separate ways:
 *
 *  1. An id that cannot exist: `"__no_such_model_zz__ is not supported by
 *     TokenPlan"` (this is the free key-validity oracle: 404 = key fine).
 *  2. A **transient upstream state on a real, listed, working model.**
 *     `Atria-Dawn-Preview` answered this four times in a row, was still present in
 *     `GET /v1/models` throughout, and answered 200 on both `/v1/chat/completions`
 *     and `/v1/responses` minutes before and after. So this code does not mean
 *     "the model is gone".
 *  3. On that same model, an over-cap `max_tokens` (262 144, where 196 608 was the
 *     highest accepted) also produced it instead of a 400 — an output-limit
 *     problem wearing a "model not available" message.
 *
 * Left non-retryable on purpose: pi would otherwise loop on a 404 that may be
 * permanent (entitlement), and the fix for the transient case is seconds-to-
 * minutes away, which is a human decision, not a retry budget.
 */
export function isModelNotAvailable(errorMessage: string): boolean {
  const parsed = parseGatewayError(errorMessage);
  return !!parsed && parsed.status === 404 && parsed.code === "model_not_available";
}

export function clarifyModelNotAvailableError(
  errorMessage: string,
  modelId?: string,
): string | null {
  if (!isModelNotAvailable(errorMessage)) return null;
  if (isAlreadyRewritten(errorMessage)) return null; // idempotent
  const parsed = parseGatewayError(errorMessage)!;
  return (
    `${PROVIDER_ID}: ${modelId ? `model \`${modelId}\` is ` : "the requested model is "}not served by ` +
    "TokenPlan right now (404 `model_not_available`). This code covers three different situations and " +
    "the gateway does not say which: the id does not exist or is misspelled; this key is not entitled " +
    "to it (`GET /v1/models` lists only what the key may call — re-run `pi --list-models` to refresh); " +
    "or the upstream channel is temporarily out, which was measured on a model that stayed listed and " +
    "worked again minutes later, so waiting and retrying once is reasonable. On Atria-Dawn-Preview it " +
    "also appears when `max_tokens` is above the model's real ceiling, which is lower than its listing " +
    `claims. Docs: ${DOCS_URL}${trace(parsed)}`
  );
}

// ---------------------------------------------------------------------------
// base URL and route mistakes
// ---------------------------------------------------------------------------

/**
 * The single most likely configuration error, and the platform's own integration
 * guides warn about it: the OpenAI-compatible base URL ends in `/v1` and the
 * Anthropic one does not, so a copied config produces a route that does not
 * exist. Measured shapes: `404 404 page not found` (19-byte `text/plain`, no JSON
 * envelope, no `request_id`) for `/chat/completions` without `/v1`, and
 * `405 status code (no body)` for a method the route does not allow.
 */
export function isRouteError(errorMessage: string): boolean {
  const parsed = parseGatewayError(errorMessage);
  if (!parsed || parsed.enveloped) return false;
  if (parsed.status === 405) return true;
  return parsed.status === 404 && /page not found|not found/i.test(parsed.message);
}

export function clarifyRouteError(errorMessage: string, baseUrl?: string): string | null {
  if (!isRouteError(errorMessage)) return null;
  if (isAlreadyRewritten(errorMessage)) return null; // idempotent
  const parsed = parseGatewayError(errorMessage)!;
  return (
    `${PROVIDER_ID}: the gateway has no such route (HTTP ${parsed.status}${
      parsed.message ? `, "${parsed.message}"` : ", empty body"
    }). This gateway serves exactly four paths — GET /v1/models, POST /v1/chat/completions, POST ` +
    "/v1/responses, POST /v1/messages — and answers anything else with a bare text 404 that carries no " +
    "error object and no request_id. The usual cause is the base URL: the OpenAI-compatible one ends " +
    "in `/v1` (this plugin expects " +
    `${baseUrl ?? "https://discovery-api.intern-ai.org.cn/v1"}), while the Anthropic-compatible one is ` +
    "the bare host. Check `TOKENPLAN_INTERN_AI_BASE_URL` if it is set; a doubled `/v1/v1` and a missing " +
    "`/v1` were both measured to answer exactly like this."
  );
}

// ---------------------------------------------------------------------------
// upstream rejections whose reason the gateway does not relay
// ---------------------------------------------------------------------------

/**
 * `upstream_request_rejected` with nothing but an HTTP reason phrase.
 *
 * Measured: `role: "developer"` → HTTP 422 `"Unprocessable Entity"`. The upstream
 * almost certainly said why (the InternLM-family API answers that role with
 * "Invalid role 'developer'. Must be one of: assistant, system, tool, user"), but
 * TokenPlan relays only the status text, so the actionable part is lost. This
 * plugin does not send that role any more (`supportsDeveloperRole: false` in
 * models.ts), which is the actual fix; this message exists for whatever else the
 * upstream may reject, and says plainly that the detail is not recoverable here.
 */
export function isOpaqueUpstreamRejection(errorMessage: string): boolean {
  const parsed = parseGatewayError(errorMessage);
  if (!parsed || parsed.code !== "upstream_request_rejected") return false;
  if (isThrottled(errorMessage)) return false;
  // An upstream context-limit rejection carries real numbers and pi already
  // recognises it as overflow; leave that one alone.
  if (UPSTREAM_OVERFLOW_RE.test(parsed.message)) return false;
  return /^(unprocessable entity|bad request|not found|internal server error|service unavailable|gateway timeout)\.?$/i.test(
    parsed.message.trim(),
  );
}

export function clarifyOpaqueUpstreamRejection(errorMessage: string): string | null {
  if (!isOpaqueUpstreamRejection(errorMessage)) return null;
  if (isAlreadyRewritten(errorMessage)) return null; // idempotent
  const parsed = parseGatewayError(errorMessage)!;
  return (
    `${PROVIDER_ID}: the upstream model service rejected the request (HTTP ${parsed.status}, ` +
    "`upstream_request_rejected`) and TokenPlan relayed only the HTTP reason phrase — the upstream's " +
    `own explanation (${JSON.stringify(parsed.message)}) is not passed through, so the detail is not recoverable from ` +
    "here. The one cause measured on this gateway was a `developer`-role message, which this plugin no " +
    "longer sends; if it recurs, the request body is the thing to inspect. Not retryable as-is: the " +
    `same request will be rejected the same way.${trace(parsed)}`
  );
}

/**
 * `max_tokens` above the model's window — the configuration error that must not
 * be mistaken for overflow.
 *
 * Measured on all ten models: at `window + 1` the gateway answers HTTP 400 `"max
 * output tokens exceed the model's context limit"` (Atria-Dawn-Preview answers 404
 * `model_not_available` instead — see above). pi sends `max_tokens =
 * model.maxTokens`, which this catalog pins to 16 384, so reaching this error
 * means something overrode it.
 */
export function clarifyMaxTokensError(errorMessage: string): string | null {
  if (!isMaxTokensOverWindow(errorMessage)) return null;
  if (isAlreadyRewritten(errorMessage)) return null; // idempotent
  const parsed = parseGatewayError(errorMessage)!;
  return (
    `${PROVIDER_ID}: the requested output cap is above the model's context window (HTTP 400). On this ` +
    "gateway `max_tokens` may not exceed the window — measured on all ten models, at window+1 — and the " +
    "upstream additionally requires prompt + max_tokens to fit inside it. This catalog publishes " +
    "maxTokens 16384 for exactly that reason (pi compacts at contextWindow − reserveTokens, 16384 by " +
    "default, so the sum stays inside the window); an explicit `--max-tokens` override or a lowered " +
    "`reserveTokens` setting is what produces this. Compact the session or lower the cap instead of " +
    `retrying.${trace(parsed)}`
  );
}

// ---------------------------------------------------------------------------
// dispatch
// ---------------------------------------------------------------------------

/** Only rewrite this provider's error stops. */
export function shouldClarify(message: {
  role?: string;
  stopReason?: string;
  provider?: string;
}): boolean {
  return message.role === "assistant" && message.stopReason === "error" && message.provider === PROVIDER_ID;
}

/**
 * The one rewrite to apply, in the order that matters:
 *
 *  1. overflow (compaction is the only recovery that saves the session)
 *  2. quota (must become non-retryable before anything can make it retryable)
 *  3. throttle (stays retryable; never says "quota exceeded")
 *  4. `max_tokens` over window (looks like overflow, is not)
 *  5. auth
 *  6. model not available
 *  7. route / base URL
 *  8. opaque upstream rejection
 *
 * Returns null when nothing applies, so the caller can leave the message alone.
 */
export function clarifyErrorMessage(errorMessage: string, modelId?: string, baseUrl?: string): string | null {
  return (
    normalizeOverflowError(errorMessage) ??
    clarifyQuotaError(errorMessage) ??
    clarifyThrottleError(errorMessage) ??
    clarifyMaxTokensError(errorMessage) ??
    clarifyAuthError(errorMessage) ??
    clarifyModelNotAvailableError(errorMessage, modelId) ??
    clarifyRouteError(errorMessage, baseUrl) ??
    clarifyOpaqueUpstreamRejection(errorMessage)
  );
}
