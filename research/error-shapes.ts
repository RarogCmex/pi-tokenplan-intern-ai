/**
 * Scratch: what does pi actually make of each recorded gateway body?
 *
 * Runs pi-ai's real `openai-completions` adapter (`streamSimple`, the same
 * `openAICompletionsApi()` `index.ts` registers) with a per-call stub `fetch`
 * that returns one recorded body, then prints the `errorMessage` pi composes plus
 * what pi's own classifiers say about it. The error layer is written against this
 * output, not against an idea of it.
 *
 * Usage: node --import ./test/no-network.ts research/error-shapes.ts
 */

import { isContextOverflow, isRetryableAssistantError, normalizeContext } from "@earendil-works/pi-ai";
import { openAICompletionsApi } from "@earendil-works/pi-ai/api/openai-completions.lazy";
import * as F from "../test/fixtures.ts";
import { buildModels, DEFAULT_BASE_URL, PROVIDER_ID } from "../models.ts";

const api = openAICompletionsApi();
const model = buildModels(DEFAULT_BASE_URL).find((m) => m.id === "intern-s2")!;

const transcript = normalizeContext({
  systemPrompt: "You are pi.",
  messages: [{ role: "user", content: "say ok", timestamp: Date.now() }],
});

const bodies: [string, string, number][] = [
  ["400 invalid_media (measured)", F.BODY_400_INVALID_MEDIA_INLINE_IMAGE_VALID, 400],
  ["400 responses max_output_tokens floor (measured)", F.BODY_400_INVALID_REQUEST_ERROR_FIELD_MAX_OUTPUT, 400],
  ["400 max output tokens exceed (measured)", F.BODY_400_INVALID_REQUEST_ERROR_MAX_OUTPUT_TOKENS, 400],
  ["400 estimated input tokens exceed (measured)", F.BODY_400_INVALID_REQUEST_ERROR_ESTIMATED_INPUT_TOKENS, 400],
  ["400 missing field model (measured)", F.BODY_400_INVALID_REQUEST_ERROR_MISSING_FIELD_MODEL, 400],
  ["400 upstream: maximum context length (measured)", F.BODY_400_UPSTREAM_REQUEST_REJECTED_THIS_MODEL_MAXIMUM, 400],
  ["401 invalid_api_key (measured)", F.BODY_401_INVALID_API_KEY_INVALID_API_KEY, 401],
  ["404 model_not_available Atria (measured)", F.BODY_404_MODEL_NOT_AVAILABLE_ATRIA_DAWN_PREVIEW, 404],
  ["404 model_not_available impossible id (measured)", F.BODY_404_MODEL_NOT_AVAILABLE_SUCH_MODEL_SUPPORTED, 404],
  ["422 developer role (measured)", F.BODY_422_UPSTREAM_REQUEST_REJECTED_UNPROCESSABLE_ENTITY, 422],
  ["429 cluster RPM (measured)", F.BODY_429_UPSTREAM_REQUEST_REJECTED_CLUSTER_RPM_RATE, 429],
  ["429 quota_exceeded (DOCUMENTED)", F.BODY_429_QUOTA_EXCEEDED, 429],
  ["429 rate_limit_exceeded (DOCUMENTED)", F.BODY_429_RATE_LIMIT_EXCEEDED, 429],
  ["403 api_key_disabled (DOCUMENTED)", F.BODY_403_API_KEY_DISABLED, 403],
  ["403 whitelist_required (DOCUMENTED)", F.BODY_403_WHITELIST_REQUIRED, 403],
  ["409 model_conflict (DOCUMENTED)", F.BODY_409_MODEL_CONFLICT, 409],
  ["502 channel_unreachable (DOCUMENTED)", F.BODY_502_CHANNEL_UNREACHABLE, 502],
  ["503 quota_service_unavailable (DOCUMENTED)", F.BODY_503_QUOTA_SERVICE_UNAVAILABLE, 503],
  ["404 route absent, text/plain (measured)", F.BODY_ROUTE_ABSENT, 404],
  ["405 empty body (measured)", F.BODY_405_NO_CODE_MESSAGE, 405],
];

for (const [label, body, status] of bodies) {
  const stub = (async () =>
    new Response(body, {
      status,
      headers: {
        "content-type": body.startsWith("{") ? "application/json" : "text/plain; charset=utf-8",
        "x-request-id": "req_probe",
      },
    })) as unknown as typeof fetch;

  const stream = api.streamSimple(model, transcript, {
    apiKey: "sk_test",
    maxTokens: 8,
    fetch: stub,
  });
  const message = await stream.result();
  const err = message.errorMessage ?? "";
  console.log(`\n### ${label}`);
  console.log(`  stopReason=${message.stopReason}`);
  console.log(`  errorMessage=${JSON.stringify(err)}`);
  console.log(
    `  pi classifiers: overflow=${isContextOverflow(message as never)} retryable=${isRetryableAssistantError(message as never)}`,
  );
}
console.log(`\n(provider under test: ${PROVIDER_ID})`);
