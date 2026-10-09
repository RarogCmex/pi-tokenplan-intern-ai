/**
 * Error-layer tests, driven by **recorded** gateway bodies.
 *
 * Two rules shape this file, and both come from this repo family's history:
 *
 *  1. The bodies are the ones the gateway actually sent (`test/fixtures.ts`,
 *     generated from `research/probes/ledger-*.json`). Two of the four worst
 *     false claims in the earlier build sessions came from a synthetic fixture
 *     standing in for a recorded one, so a fixture that was never observed is
 *     labelled `DOCUMENTED` at its point of use and is asserted separately from
 *     the measured ones.
 *  2. The strings the error layer matches on are derived by running **pi's real
 *     adapter** over each body (`rejected()` below), not written by hand. pi's
 *     flattening is an implementation detail that has changed before: it unwraps
 *     the `error` envelope, drops the top-level `request_id`, and formats a
 *     non-JSON body differently from a JSON one. Asserting against a remembered
 *     format would test the memory.
 *
 * Every rewrite is then checked against pi's *real* classifiers
 * (`isContextOverflow`, `isRetryableAssistantError`), before and after, so a
 * rewrite that stops compaction or starts a retry loop fails here.
 */

import assert from "node:assert/strict";
import test, { describe } from "node:test";
import {
  isContextOverflow,
  isRetryableAssistantError,
  normalizeContext,
  type AssistantMessage,
} from "@earendil-works/pi-ai";
import { openAICompletionsApi } from "@earendil-works/pi-ai/api/openai-completions.lazy";
import * as F from "./fixtures.ts";
import {
  clarifyAuthError,
  clarifyErrorMessage,
  clarifyMaxTokensError,
  clarifyModelNotAvailableError,
  clarifyOpaqueUpstreamRejection,
  clarifyQuotaError,
  clarifyRouteError,
  clarifyThrottleError,
  isAuthError,
  isMaxTokensOverWindow,
  isModelNotAvailable,
  isOpaqueUpstreamRejection,
  isQuotaExhausted,
  isRouteError,
  isThrottled,
  normalizeOverflowError,
  OVERFLOW_PREFIX,
  parseGatewayError,
} from "../errors.ts";
import { buildModels, CONSOLE_URL, DEFAULT_BASE_URL, PROVIDER_ID } from "../models.ts";

const api = openAICompletionsApi();
const model = buildModels(DEFAULT_BASE_URL).find((m) => m.id === "intern-s2")!;

const transcript = normalizeContext({
  systemPrompt: "You are pi.",
  messages: [{ role: "user", content: "say ok", timestamp: Date.now() }],
});

/** Run pi's real adapter against a recorded body and return the message pi ends
 *  up with — including the `errorMessage` string our layer has to work on. */
async function rejected(body: string, status: number, contentType?: string): Promise<AssistantMessage> {
  const stub = (async () =>
    new Response(body, {
      status,
      headers: {
        "content-type": contentType ?? (body.trimStart().startsWith("{") ? "application/json" : "text/plain; charset=utf-8"),
        "x-request-id": "req_test",
      },
    })) as unknown as typeof fetch;
  const stream = api.streamSimple(model, transcript, { apiKey: "sk_test", maxTokens: 8, fetch: stub });
  return await stream.result();
}

/** The rewritten message, in the shape pi's classifiers consume. */
function withError(message: AssistantMessage, errorMessage: string): AssistantMessage {
  return { ...message, errorMessage } as AssistantMessage;
}

describe("what pi makes of the recorded bodies (the before state)", () => {
  test("an OpenAI-shaped envelope survives as `<status>: <inner error json>`", async () => {
    const message = await rejected(F.BODY_401_INVALID_API_KEY_INVALID_API_KEY, 401);
    assert.equal(message.stopReason, "error");
    assert.equal(message.provider, PROVIDER_ID);
    const err = message.errorMessage!;
    assert.match(err, /^401: \{/);
    assert.match(err, /invalid_api_key/);
    assert.match(err, /trace_id/);
  });

  test("the gateway's top-level request_id is dropped by pi, and the trace_id survives", async () => {
    const message = await rejected(F.BODY_401_INVALID_API_KEY_INVALID_API_KEY, 401);
    const err = message.errorMessage!;
    // The recorded body carries both ids. pi-ai's completions adapter unwraps
    // `error` and re-serialises only that inner object, so the top-level
    // `request_id` — the one the platform's support form asks for — is gone,
    // while `trace_id` (inside `error`) survives. Every rewrite therefore quotes
    // the trace_id and says which one support wants.
    assert.equal(err.includes("req_53e55a8b-772a-4ddd-8da2-38b105d082d0"), false);
    assert.equal(err.includes("request_id"), false);
    assert.ok(err.includes("1074002d18e4cfc89659b108cbda7082"));
  });

  test("a bare text body and an empty body get their own shapes", async () => {
    const route = await rejected(F.BODY_ROUTE_ABSENT, 404);
    assert.match(route.errorMessage!, /^404 404 page not found/);
    const empty = await rejected("", 405);
    assert.match(empty.errorMessage!, /^405 status code \(no body\)/);
  });

  test("pi does NOT recognise the gateway's own overflow wording", async () => {
    const message = await rejected(F.BODY_400_INVALID_REQUEST_ERROR_ESTIMATED_INPUT_TOKENS, 400);
    assert.equal(isContextOverflow(message), false, "if this ever passes, the rewrite is dead weight");
  });

  test("pi DOES recognise the upstream channel's overflow wording", async () => {
    const message = await rejected(F.BODY_400_UPSTREAM_REQUEST_REJECTED_THIS_MODEL_MAXIMUM, 400);
    assert.equal(isContextOverflow(message), true);
  });

  test("pi treats an exhausted 墨点 balance as retryable — the bug this layer exists for", async () => {
    // DOCUMENTED body (quota_exceeded was never forced: it needs an emptied
    // account). The classification is what matters and it is measured against
    // pi's real retry patterns: `quota exceeded` (space) is on pi's
    // non-retryable list, the gateway's code is `quota_exceeded` (underscore),
    // and `429` is on the retryable list.
    const message = await rejected(F.BODY_429_QUOTA_EXCEEDED, 429);
    assert.equal(isRetryableAssistantError(message), true);
  });

  test("pi already retries the cluster rate limit, correctly", async () => {
    const message = await rejected(F.BODY_429_UPSTREAM_REQUEST_REJECTED_CLUSTER_RPM_RATE, 429);
    assert.equal(isRetryableAssistantError(message), true);
  });
});

describe("parseGatewayError", () => {
  test("reads status, code, type, message and trace_id out of the flattened envelope", async () => {
    const message = await rejected(F.BODY_429_UPSTREAM_REQUEST_REJECTED_CLUSTER_RPM_RATE, 429);
    const parsed = parseGatewayError(message.errorMessage!)!;
    assert.equal(parsed.status, 429);
    assert.equal(parsed.code, "upstream_request_rejected");
    assert.equal(parsed.type, "invalid_request_error");
    assert.equal(parsed.message, "Cluster RPM rate limit exceeded.");
    assert.equal(parsed.traceId, "b659fbaec3c3e347da1b0ab15b5e2644");
    assert.equal(parsed.enveloped, true);
  });

  test("handles the non-enveloped shapes", () => {
    assert.deepEqual(
      { ...parseGatewayError("404 404 page not found")!, enveloped: false, code: null },
      { status: 404, code: null, type: null, message: "404 page not found", traceId: null, enveloped: false },
    );
    const empty = parseGatewayError("405 status code (no body)")!;
    assert.equal(empty.status, 405);
    assert.equal(empty.message, "");
    assert.equal(empty.enveloped, false);
  });

  test("returns null for anything that is not this gateway's shape", () => {
    assert.equal(parseGatewayError(""), null);
    assert.equal(parseGatewayError("Something went wrong"), null);
    assert.equal(parseGatewayError("fetch failed"), null);
    assert.equal(parseGatewayError(undefined as unknown as string), null);
  });
});

describe("overflow → auto-compaction", () => {
  test("prefixes the gateway's input-overflow wording so pi compacts", async () => {
    const message = await rejected(F.BODY_400_INVALID_REQUEST_ERROR_ESTIMATED_INPUT_TOKENS, 400);
    const rewritten = normalizeOverflowError(message.errorMessage!)!;
    assert.ok(rewritten.startsWith(OVERFLOW_PREFIX));
    assert.equal(isContextOverflow(withError(message, rewritten)), true);
  });

  test("the rewritten overflow is still not retryable (compaction, not a retry loop)", async () => {
    const message = await rejected(F.BODY_400_INVALID_REQUEST_ERROR_ESTIMATED_INPUT_TOKENS, 400);
    const rewritten = normalizeOverflowError(message.errorMessage!)!;
    assert.equal(isRetryableAssistantError(withError(message, rewritten)), false);
  });

  test("leaves the upstream wording alone (pi already compacts on it)", async () => {
    const message = await rejected(F.BODY_400_UPSTREAM_REQUEST_REJECTED_THIS_MODEL_MAXIMUM, 400);
    assert.equal(normalizeOverflowError(message.errorMessage!), null);
    assert.equal(isContextOverflow(message), true);
  });

  test("does not treat the max_tokens cap error as overflow", async () => {
    const message = await rejected(F.BODY_400_INVALID_REQUEST_ERROR_MAX_OUTPUT_TOKENS, 400);
    assert.equal(normalizeOverflowError(message.errorMessage!), null);
    assert.equal(isContextOverflow(message), false);
    assert.equal(isMaxTokensOverWindow(message.errorMessage!), true);
  });

  test("is idempotent and narrow", async () => {
    const message = await rejected(F.BODY_400_INVALID_REQUEST_ERROR_ESTIMATED_INPUT_TOKENS, 400);
    const once = normalizeOverflowError(message.errorMessage!)!;
    assert.equal(normalizeOverflowError(once), null);
    // Another provider's overflow, and a rate limit that merely mentions tokens.
    assert.equal(
      normalizeOverflowError('400: {"message":"estimated input tokens exceed the model\'s context limit","code":"x"}'.replace("400", "429")),
      null,
    );
    assert.equal(normalizeOverflowError('429: {"message":"Rate limit exceeded","code":"rate_limit_exceeded"}'), null);
  });
});

describe("429 quota_exceeded → non-retryable, with a way out", () => {
  test("recognises the documented body and makes pi stop retrying", async () => {
    const message = await rejected(F.BODY_429_QUOTA_EXCEEDED, 429);
    assert.equal(isQuotaExhausted(message.errorMessage!), true);
    const rewritten = clarifyQuotaError(message.errorMessage!)!;
    assert.equal(isRetryableAssistantError(withError(message, rewritten)), false);
  });

  test("the rewrite contains the space-separated phrase pi's non-retryable list needs", async () => {
    const message = await rejected(F.BODY_429_QUOTA_EXCEEDED, 429);
    const rewritten = clarifyQuotaError(message.errorMessage!)!;
    assert.match(rewritten, /quota exceeded/);
    assert.match(rewritten, /quota_exceeded/); // the gateway's own code, quoted
  });

  test("says what to do: the console is the only balance view, and the free models still work", async () => {
    const message = await rejected(F.BODY_429_QUOTA_EXCEEDED, 429);
    const rewritten = clarifyQuotaError(message.errorMessage!)!;
    assert.ok(rewritten.includes(CONSOLE_URL));
    assert.match(rewritten, /intern-s2/);
    assert.match(rewritten, /墨点/);
    assert.match(rewritten, /trace_id 00000000000000000000000000000000/);
  });

  test("does not fire on the cluster rate limit, the 503 quota *service*, or a plain 429", async () => {
    const cluster = await rejected(F.BODY_429_UPSTREAM_REQUEST_REJECTED_CLUSTER_RPM_RATE, 429);
    assert.equal(isQuotaExhausted(cluster.errorMessage!), false);
    assert.equal(clarifyQuotaError(cluster.errorMessage!), null);

    const service = await rejected(F.BODY_503_QUOTA_SERVICE_UNAVAILABLE, 503);
    assert.equal(isQuotaExhausted(service.errorMessage!), false);
    assert.equal(isRetryableAssistantError(service), true, "a quota *service* outage must stay retryable");

    const documentedRate = await rejected(F.BODY_429_RATE_LIMIT_EXCEEDED, 429);
    assert.equal(isQuotaExhausted(documentedRate.errorMessage!), false);
  });

  test("is idempotent", async () => {
    const message = await rejected(F.BODY_429_QUOTA_EXCEEDED, 429);
    const once = clarifyQuotaError(message.errorMessage!)!;
    assert.equal(clarifyQuotaError(once), null);
  });
});

describe("429 rate limit → still retryable, but explained", () => {
  test("recognises the measured cluster throttle and keeps it retryable", async () => {
    const message = await rejected(F.BODY_429_UPSTREAM_REQUEST_REJECTED_CLUSTER_RPM_RATE, 429);
    assert.equal(isThrottled(message.errorMessage!), true);
    const rewritten = clarifyThrottleError(message.errorMessage!)!;
    assert.equal(isRetryableAssistantError(withError(message, rewritten)), true);
    assert.match(rewritten, /cluster-level/i);
    assert.match(rewritten, /x-ratelimit/i); // the gateway sends none, so there is nothing to read
  });

  test("recognises the documented account-level rate limit too", async () => {
    const message = await rejected(F.BODY_429_RATE_LIMIT_EXCEEDED, 429);
    assert.equal(isThrottled(message.errorMessage!), true);
    const rewritten = clarifyThrottleError(message.errorMessage!)!;
    assert.equal(isRetryableAssistantError(withError(message, rewritten)), true);
    assert.equal(/cluster-level/i.test(rewritten), false);
  });

  test("never says 'quota exceeded' — that phrase would make pi give up on a transient throttle", async () => {
    const message = await rejected(F.BODY_429_UPSTREAM_REQUEST_REJECTED_CLUSTER_RPM_RATE, 429);
    const rewritten = clarifyThrottleError(message.errorMessage!)!;
    assert.equal(/quota exceeded/i.test(rewritten), false);
    assert.equal(/insufficient_quota/i.test(rewritten), false);
  });

  test("does not treat a throttle as an overflow (compaction on a 429 would be catastrophic)", async () => {
    const message = await rejected(F.BODY_429_UPSTREAM_REQUEST_REJECTED_CLUSTER_RPM_RATE, 429);
    const rewritten = clarifyThrottleError(message.errorMessage!)!;
    assert.equal(isContextOverflow(withError(message, rewritten)), false);
  });

  test("is idempotent", async () => {
    const message = await rejected(F.BODY_429_UPSTREAM_REQUEST_REJECTED_CLUSTER_RPM_RATE, 429);
    const once = clarifyThrottleError(message.errorMessage!)!;
    assert.equal(clarifyThrottleError(once), null);
  });
});

describe("auth errors", () => {
  test("401 invalid_api_key becomes an actionable, non-retryable sentence", async () => {
    const message = await rejected(F.BODY_401_INVALID_API_KEY_INVALID_API_KEY, 401);
    assert.equal(isAuthError(message.errorMessage!), true);
    const rewritten = clarifyAuthError(message.errorMessage!)!;
    assert.equal(isRetryableAssistantError(withError(message, rewritten)), false);
    assert.match(rewritten, new RegExp(`/login ${PROVIDER_ID}`));
    assert.match(rewritten, /TOKENPLAN_INTERN_AI_API_KEY/);
    assert.ok(rewritten.includes(CONSOLE_URL));
    assert.match(rewritten, /quota_exceeded/); // the distinction users actually need
  });

  test("403 api_key_disabled and whitelist_required are recognised (DOCUMENTED bodies)", async () => {
    for (const [body, status] of [
      [F.BODY_403_API_KEY_DISABLED, 403],
      [F.BODY_403_WHITELIST_REQUIRED, 403],
    ] as const) {
      const message = await rejected(body, status);
      assert.equal(isAuthError(message.errorMessage!), true, body.slice(0, 60));
      const rewritten = clarifyAuthError(message.errorMessage!)!;
      assert.equal(isRetryableAssistantError(withError(message, rewritten)), false);
    }
    const whitelist = await rejected(F.BODY_403_WHITELIST_REQUIRED, 403);
    assert.match(clarifyAuthError(whitelist.errorMessage!)!, /whitelist/);
  });

  test("does not fire on a 404, a 429 or another provider's 401", async () => {
    const notFound = await rejected(F.BODY_404_MODEL_NOT_AVAILABLE_SUCH_MODEL_SUPPORTED, 404);
    assert.equal(isAuthError(notFound.errorMessage!), false);
    const throttled = await rejected(F.BODY_429_UPSTREAM_REQUEST_REJECTED_CLUSTER_RPM_RATE, 429);
    assert.equal(isThrottled(throttled.errorMessage!), true);
    assert.equal(isAuthError(throttled.errorMessage!), false);
    assert.equal(clarifyAuthError("401: Incorrect API key provided"), null);
  });
});

describe("404 model_not_available", () => {
  test("explains the three things this code can mean, including the transient one", async () => {
    const message = await rejected(F.BODY_404_MODEL_NOT_AVAILABLE_ATRIA_DAWN_PREVIEW, 404);
    assert.equal(isModelNotAvailable(message.errorMessage!), true);
    const rewritten = clarifyModelNotAvailableError(message.errorMessage!, "Atria-Dawn-Preview")!;
    assert.match(rewritten, /Atria-Dawn-Preview/);
    assert.match(rewritten, /entitled/);
    assert.match(rewritten, /temporarily out/);
    assert.match(rewritten, /max_tokens/);
    assert.equal(isRetryableAssistantError(withError(message, rewritten)), false);
    assert.equal(isContextOverflow(withError(message, rewritten)), false);
  });

  test("keeps the trace_id and says why request_id is missing", async () => {
    const message = await rejected(F.BODY_404_MODEL_NOT_AVAILABLE_SUCH_MODEL_SUPPORTED, 404);
    const rewritten = clarifyModelNotAvailableError(message.errorMessage!)!;
    assert.match(rewritten, /trace_id abe144c198b8df00260ad6e838cb5d89/);
    assert.match(rewritten, /request_id/);
  });

  test("is idempotent and does not fire on the route-absent 404", async () => {
    const message = await rejected(F.BODY_404_MODEL_NOT_AVAILABLE_SUCH_MODEL_SUPPORTED, 404);
    const once = clarifyModelNotAvailableError(message.errorMessage!)!;
    assert.equal(clarifyModelNotAvailableError(once), null);

    const route = await rejected(F.BODY_ROUTE_ABSENT, 404);
    assert.equal(isModelNotAvailable(route.errorMessage!), false);
    assert.equal(isRouteError(route.errorMessage!), true);
  });
});

describe("route / base URL errors", () => {
  test("the bare text 404 explains the /v1 rule", async () => {
    const message = await rejected(F.BODY_ROUTE_ABSENT, 404);
    const rewritten = clarifyRouteError(message.errorMessage!)!;
    assert.match(rewritten, /\/v1/);
    assert.match(rewritten, /TOKENPLAN_INTERN_AI_BASE_URL/);
    assert.equal(isRetryableAssistantError(withError(message, rewritten)), false);
  });

  test("the empty-body 405 is recognised as a routing problem", async () => {
    const message = await rejected("", 405);
    assert.equal(isRouteError(message.errorMessage!), true);
    assert.match(clarifyRouteError(message.errorMessage!)!, /405/);
  });

  test("an enveloped 404 is never treated as a routing problem", async () => {
    const message = await rejected(F.BODY_404_MODEL_NOT_AVAILABLE_SUCH_MODEL_SUPPORTED, 404);
    assert.equal(isRouteError(message.errorMessage!), false);
  });
});

describe("opaque upstream rejections", () => {
  test("the measured 422 says the upstream's reason was not relayed", async () => {
    const message = await rejected(F.BODY_422_UPSTREAM_REQUEST_REJECTED_UNPROCESSABLE_ENTITY, 422);
    assert.equal(isOpaqueUpstreamRejection(message.errorMessage!), true);
    const rewritten = clarifyOpaqueUpstreamRejection(message.errorMessage!)!;
    assert.match(rewritten, /upstream_request_rejected/);
    assert.match(rewritten, /developer/); // the one measured cause
    assert.equal(isRetryableAssistantError(withError(message, rewritten)), false);
  });

  test("an upstream rejection that carries real information is left alone", async () => {
    const message = await rejected(F.BODY_400_UPSTREAM_REQUEST_REJECTED_THIS_MODEL_MAXIMUM, 400);
    assert.equal(isOpaqueUpstreamRejection(message.errorMessage!), false);
    assert.equal(clarifyOpaqueUpstreamRejection(message.errorMessage!), null);
    const throttled = await rejected(F.BODY_429_UPSTREAM_REQUEST_REJECTED_CLUSTER_RPM_RATE, 429);
    assert.equal(isOpaqueUpstreamRejection(throttled.errorMessage!), false);
  });
});

describe("max_tokens above the window", () => {
  test("is explained as a configuration error, not an overflow", async () => {
    const message = await rejected(F.BODY_400_INVALID_REQUEST_ERROR_MAX_OUTPUT_TOKENS, 400);
    const rewritten = clarifyMaxTokensError(message.errorMessage!)!;
    assert.match(rewritten, /16384|16 384/);
    assert.match(rewritten, /reserveTokens/);
    assert.equal(isContextOverflow(withError(message, rewritten)), false);
    assert.equal(isRetryableAssistantError(withError(message, rewritten)), false);
  });
});

describe("idempotence: no rewrite fires twice, on any branch", () => {
  // Each clarify* used to carry its own hand-written "already rewritten" phrase, and
  // one of them ("was rejected by the gateway") did not appear in the 403 branches'
  // output at all — they say "was disabled". They now share one generated marker, and
  // this test is what keeps it true: every branch, fed its own output, must return
  // null. A phrase-based guard can only be checked by running it.
  const cases: [string, number, (text: string) => string | null][] = [
    [F.BODY_429_QUOTA_EXCEEDED, 429, clarifyQuotaError],
    [F.BODY_429_UPSTREAM_REQUEST_REJECTED_CLUSTER_RPM_RATE, 429, clarifyThrottleError],
    [F.BODY_429_RATE_LIMIT_EXCEEDED, 429, clarifyThrottleError],
    [F.BODY_401_INVALID_API_KEY_INVALID_API_KEY, 401, clarifyAuthError],
    [F.BODY_403_API_KEY_DISABLED, 403, clarifyAuthError],
    [F.BODY_403_WHITELIST_REQUIRED, 403, clarifyAuthError],
    [F.BODY_404_MODEL_NOT_AVAILABLE_ATRIA_DAWN_PREVIEW, 404, clarifyModelNotAvailableError],
    [F.BODY_ROUTE_ABSENT, 404, clarifyRouteError],
    [F.BODY_405_NO_CODE_MESSAGE, 405, clarifyRouteError],
    [F.BODY_422_UPSTREAM_REQUEST_REJECTED_UNPROCESSABLE_ENTITY, 422, clarifyOpaqueUpstreamRejection],
    [F.BODY_400_INVALID_REQUEST_ERROR_MAX_OUTPUT_TOKENS, 400, clarifyMaxTokensError],
  ];
  for (const [body, status, fn] of cases) {
    test(`${fn.name} is idempotent for ${status} ${body.slice(12, 48)}…`, async () => {
      const message = await rejected(body, status);
      const once = fn(message.errorMessage!);
      assert.ok(once, "first pass should rewrite");
      assert.ok(once!.startsWith(`${PROVIDER_ID}: `), "every rewrite carries the shared marker");
      assert.equal(fn(once!), null, "second pass must be a no-op");
      // ...and the dispatch entry point agrees.
      assert.equal(clarifyErrorMessage(once!, model.id, DEFAULT_BASE_URL), null);
    });
  }
});

describe("clarifyErrorMessage dispatch", () => {
  test("picks the overflow rewrite first", async () => {
    const message = await rejected(F.BODY_400_INVALID_REQUEST_ERROR_ESTIMATED_INPUT_TOKENS, 400);
    assert.ok(clarifyErrorMessage(message.errorMessage!, model.id, DEFAULT_BASE_URL)!.startsWith(OVERFLOW_PREFIX));
  });

  test("picks quota over throttle for the same status", async () => {
    const quota = await rejected(F.BODY_429_QUOTA_EXCEEDED, 429);
    const rewritten = clarifyErrorMessage(quota.errorMessage!, model.id, DEFAULT_BASE_URL)!;
    assert.match(rewritten, /墨点 quota exceeded/);
    assert.equal(isRetryableAssistantError(withError(quota, rewritten)), false);
  });

  test("returns null when nothing applies, so pi's own message survives", async () => {
    const message = await rejected(F.BODY_400_INVALID_MEDIA_INLINE_IMAGE_VALID, 400);
    assert.equal(clarifyErrorMessage(message.errorMessage!, model.id, DEFAULT_BASE_URL), null);
    // ...and the unrewritten invalid_media message is still not retryable.
    assert.equal(isRetryableAssistantError(message), false);
  });

  test("leaves another gateway's overflow wording alone", async () => {
    // Narrowness. This is Sarvam's recorded 422 (a different gateway, a
    // different wording for the same condition). It must not be rewritten here:
    // a rewrite that fires on any provider's text is a rewrite that will
    // eventually corrupt someone else's error.
    const sarvam =
      '422: {"message":"prompt_tokens (200008) + max_tokens (8) = 200016 exceeds the model context window of 128000 tokens for sarvam-105b.","code":"unprocessable_entity_error","request_id":"20260926_bbf1f0ed"}';
    assert.equal(normalizeOverflowError(sarvam), null);
    assert.equal(clarifyErrorMessage(sarvam, "sarvam-105b", "https://api.sarvam.ai/v1"), null);
    // And the provider guard itself lives in index.ts, asserted in entry.test.ts.
    const message = await rejected(F.BODY_400_INVALID_REQUEST_ERROR_ESTIMATED_INPUT_TOKENS, 400);
    assert.ok(clarifyErrorMessage(message.errorMessage!, model.id, DEFAULT_BASE_URL));
  });

  test("never rewrites a message into something pi would retry", async () => {
    const cases: [string, number][] = [
      [F.BODY_400_INVALID_REQUEST_ERROR_ESTIMATED_INPUT_TOKENS, 400],
      [F.BODY_400_INVALID_REQUEST_ERROR_MAX_OUTPUT_TOKENS, 400],
      [F.BODY_401_INVALID_API_KEY_INVALID_API_KEY, 401],
      [F.BODY_403_API_KEY_DISABLED, 403],
      [F.BODY_404_MODEL_NOT_AVAILABLE_SUCH_MODEL_SUPPORTED, 404],
      [F.BODY_422_UPSTREAM_REQUEST_REJECTED_UNPROCESSABLE_ENTITY, 422],
      [F.BODY_429_QUOTA_EXCEEDED, 429],
      [F.BODY_ROUTE_ABSENT, 404],
    ];
    for (const [body, status] of cases) {
      const message = await rejected(body, status);
      const rewritten = clarifyErrorMessage(message.errorMessage!, model.id, DEFAULT_BASE_URL);
      if (!rewritten) continue;
      assert.equal(
        isRetryableAssistantError(withError(message, rewritten)),
        false,
        `${body.slice(0, 70)} became retryable`,
      );
    }
  });

  test("keeps the two retryable cases retryable", async () => {
    for (const body of [F.BODY_429_UPSTREAM_REQUEST_REJECTED_CLUSTER_RPM_RATE, F.BODY_502_CHANNEL_UNREACHABLE]) {
      const message = await rejected(body, body.includes("502") ? 502 : 429);
      const rewritten = clarifyErrorMessage(message.errorMessage!, model.id, DEFAULT_BASE_URL);
      assert.equal(isRetryableAssistantError(withError(message, rewritten ?? message.errorMessage!)), true, body.slice(0, 60));
    }
  });
});
