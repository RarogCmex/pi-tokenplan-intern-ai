/**
 * Fake-pi entry test: import the real extension default export with a stubbed
 * `ExtensionAPI` and assert the wiring — one provider, two hooks, and
 * deliberately **no** `before_provider_request` — then drive the hooks with the
 * message shapes pi passes them.
 *
 * The absence of a payload hook is asserted as behaviour, not left implicit:
 * `index.ts` carries a comment explaining that every payload shape pi 1.1.0
 * produces was probed against this gateway and accepted, so a future contributor
 * who adds a "fix" for a problem that does not exist here breaks this test and
 * has to go read the measurements.
 */

import assert from "node:assert/strict";
import test, { describe } from "node:test";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import tokenPlanExtension from "../index.ts";
import * as F from "./fixtures.ts";
import { CATALOG } from "../catalog.ts";
import { OVERFLOW_PREFIX } from "../errors.ts";
import { PROVIDER_ID, PROVIDER_NAME } from "../models.ts";

type Handler = (event: any, context?: any) => any;

function fakePi(): { pi: ExtensionAPI; handlers: Map<string, Handler[]>; providers: any[] } {
  const handlers = new Map<string, Handler[]>();
  const providers: any[] = [];
  const pi = {
    on: (event: string, handler: Handler) => {
      const list = handlers.get(event) ?? [];
      list.push(handler);
      handlers.set(event, list);
      return () => {};
    },
    registerProvider: (provider: any) => {
      providers.push(provider);
    },
    registerCommand: () => {},
  } as unknown as ExtensionAPI;
  return { pi, handlers, providers };
}

function run(handlers: Map<string, Handler[]>, event: string, payload: any, context?: any): any {
  const list = handlers.get(event) ?? [];
  let result: any;
  for (const handler of list) result = handler(payload, context);
  return result;
}

function errored(errorMessage: string, provider = PROVIDER_ID, model = "intern-s2") {
  return {
    message: {
      role: "assistant",
      stopReason: "error",
      provider,
      model,
      errorMessage,
      content: [],
      usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
      timestamp: Date.now(),
    },
  };
}

/** The flattened shape pi produces for a gateway body: `<status>: <inner json>`.
 *  Hand-built here for speed; `test/errors.test.ts` derives the same shape by
 *  running pi's real adapter over the recorded bodies, which is what keeps this
 *  shortcut honest. */
function flattened(status: number, body: string): string {
  const inner = JSON.parse(body).error;
  return `${status}: ${JSON.stringify(inner)}`;
}

describe("extension wiring", () => {
  test("registers one provider, with the curated catalog and the two hooks", () => {
    const { pi, handlers, providers } = fakePi();
    tokenPlanExtension(pi);
    assert.equal(providers.length, 1);
    assert.equal(providers[0].id, PROVIDER_ID);
    assert.equal(providers[0].name, PROVIDER_NAME);
    assert.equal(providers[0].getModels().length, CATALOG.length);
    assert.deepEqual([...handlers.keys()].sort(), ["message_end", "turn_end"]);
  });

  test("registers no before_provider_request hook, because no payload shape needed fixing", () => {
    const { pi, handlers } = fakePi();
    tokenPlanExtension(pi);
    assert.equal(handlers.has("before_provider_request"), false);
  });
});

describe("message_end", () => {
  test("prefixes the gateway's overflow wording so pi can compact", () => {
    const { pi, handlers } = fakePi();
    tokenPlanExtension(pi);
    const result = run(handlers, "message_end", errored(flattened(400, F.BODY_400_INVALID_REQUEST_ERROR_ESTIMATED_INPUT_TOKENS)));
    assert.ok(result.message.errorMessage.startsWith(OVERFLOW_PREFIX));
  });

  test("turns the exhausted-墨点 429 into the non-retryable explanation", () => {
    const { pi, handlers } = fakePi();
    tokenPlanExtension(pi);
    const result = run(handlers, "message_end", errored(flattened(429, F.BODY_429_QUOTA_EXCEEDED)));
    assert.match(result.message.errorMessage, /墨点 quota exceeded/);
    assert.match(result.message.errorMessage, /token-plan\/home/);
  });

  test("explains the cluster rate limit without making it look like a quota problem", () => {
    const { pi, handlers } = fakePi();
    tokenPlanExtension(pi);
    const result = run(handlers, "message_end", errored(flattened(429, F.BODY_429_UPSTREAM_REQUEST_REJECTED_CLUSTER_RPM_RATE)));
    assert.match(result.message.errorMessage, /cluster-level/);
    assert.equal(/quota exceeded/i.test(result.message.errorMessage), false);
  });

  test("names the model in a model_not_available rewrite", () => {
    const { pi, handlers } = fakePi();
    tokenPlanExtension(pi);
    const result = run(
      handlers,
      "message_end",
      errored(flattened(404, F.BODY_404_MODEL_NOT_AVAILABLE_ATRIA_DAWN_PREVIEW), PROVIDER_ID, "Atria-Dawn-Preview"),
    );
    assert.match(result.message.errorMessage, /model `Atria-Dawn-Preview`/);
  });

  test("leaves a message alone when no rewrite applies", () => {
    const { pi, handlers } = fakePi();
    tokenPlanExtension(pi);
    assert.equal(run(handlers, "message_end", errored(flattened(400, F.BODY_400_INVALID_MEDIA_INLINE_IMAGE_VALID))), undefined);
  });

  test("leaves other providers, non-error stops and non-assistant messages alone", () => {
    const { pi, handlers } = fakePi();
    tokenPlanExtension(pi);
    const overflowText = flattened(400, F.BODY_400_INVALID_REQUEST_ERROR_ESTIMATED_INPUT_TOKENS);
    assert.equal(run(handlers, "message_end", errored(overflowText, "openai")), undefined);
    assert.equal(
      run(handlers, "message_end", {
        message: { role: "assistant", stopReason: "stop", provider: PROVIDER_ID, errorMessage: overflowText },
      }),
      undefined,
    );
    assert.equal(
      run(handlers, "message_end", { message: { role: "user", stopReason: "error", provider: PROVIDER_ID, errorMessage: overflowText } }),
      undefined,
    );
    assert.equal(run(handlers, "message_end", { message: { role: "assistant", stopReason: "error", provider: PROVIDER_ID } }), undefined);
  });
});

describe("the real hook order: message_end replaces the message in place, then turn_end reads it", () => {
  /**
   * pi applies a `message_end` replacement **in place on the stored object**
   * (`_replaceMessageInPlace`, pi-coding-agent/dist/core/agent-session.js:864-877,
   * 1.1.0), so `turn_end` sees the rewritten text, not the raw gateway body. A
   * guard keyed on the raw body — or a classifier that is idempotent by design —
   * therefore goes quiet at `turn_end`, and a test that feeds `turn_end` the raw
   * message passes on a dead code path. This drives both hooks in pi's order for
   * every case that is supposed to produce a persistent entry (pitfalls P51).
   */
  function runInPiOrder(rawBody: string, status: number, hasUI = true) {
    const { pi, handlers } = fakePi();
    tokenPlanExtension(pi);
    // The stored message object, mutated in place exactly like pi does.
    const stored: Record<string, unknown> = {
      role: "assistant",
      stopReason: "error",
      provider: PROVIDER_ID,
      model: "intern-s2",
      errorMessage: flattened(status, rawBody),
    };
    const endResult = run(handlers, "message_end", { message: stored });
    if (endResult?.message) Object.assign(stored, { ...endResult.message, ...{}, ...endResult.message });
    // pi keeps identity: replace the stored object's keys with the replacement's.
    if (endResult?.message) {
      for (const key of Object.keys(stored)) delete stored[key];
      Object.assign(stored, endResult.message);
    }
    const turnResult = run(
      handlers,
      "turn_end",
      { outcome: "error", message: stored, entries: [] },
      { hasUI },
    );
    return { rewritten: stored.errorMessage as string, entry: turnResult?.entries?.[0] };
  }

  test("an exhausted balance still gets its persistent entry after the rewrite", () => {
    const { rewritten, entry } = runInPiOrder(F.BODY_429_QUOTA_EXCEEDED, 429);
    assert.match(rewritten, /墨点 quota exceeded/);
    assert.equal(entry?.customType, `${PROVIDER_ID}-quota-help`);
  });

  test("every auth code still gets its persistent entry after the rewrite", () => {
    // The 403 branches are the ones that broke elsewhere: a rewrite that
    // paraphrases instead of quoting the gateway's code leaves `turn_end` with
    // nothing to match on.
    for (const [body, status] of [
      [F.BODY_401_INVALID_API_KEY_INVALID_API_KEY, 401],
      [F.BODY_403_API_KEY_DISABLED, 403],
      [F.BODY_403_WHITELIST_REQUIRED, 403],
    ] as const) {
      const { rewritten, entry } = runInPiOrder(body, status);
      assert.equal(entry?.customType, `${PROVIDER_ID}-auth-help`, `${body.slice(0, 60)} lost its entry`);
      assert.match(entry.content, /token-plan\/home/);
      assert.ok(rewritten.length > 0);
    }
  });

  test("the text fallback still classifies a rewrite it did not see made", () => {
    // The WeakMap covers pi's normal order. This covers a turn_end handed a
    // *different* object carrying the rewritten text (a message restored from the
    // transcript, a host that reorders hooks): the fallback must recognise all
    // three of our own rewrites, including the auth one, whose flattened shape the
    // predicates can no longer parse.
    const { pi, handlers } = fakePi();
    tokenPlanExtension(pi);
    const seen = (rawBody: string, status: number) => {
      const first = fakePi();
      tokenPlanExtension(first.pi);
      const rewritten = run(first.handlers, "message_end", errored(flattened(status, rawBody))).message
        .errorMessage as string;
      return run(handlers, "turn_end", { outcome: "error", message: errored(rewritten).message, entries: [] }, { hasUI: true })
        ?.entries?.[0]?.customType;
    };
    assert.equal(seen(F.BODY_429_QUOTA_EXCEEDED, 429), `${PROVIDER_ID}-quota-help`);
    assert.equal(seen(F.BODY_401_INVALID_API_KEY_INVALID_API_KEY, 401), `${PROVIDER_ID}-auth-help`);
    assert.equal(seen(F.BODY_403_API_KEY_DISABLED, 403), `${PROVIDER_ID}-auth-help`);
    assert.equal(
      seen(F.BODY_429_UPSTREAM_REQUEST_REJECTED_CLUSTER_RPM_RATE, 429),
      undefined,
      "a transient throttle must not claim an empty balance",
    );
  });

  test("a case with no persistent entry stays silent in the real order too", () => {
    const { entry } = runInPiOrder(F.BODY_429_UPSTREAM_REQUEST_REJECTED_CLUSTER_RPM_RATE, 429);
    assert.equal(entry, undefined);
  });
});

describe("turn_end", () => {
  const quotaText = flattened(429, F.BODY_429_QUOTA_EXCEEDED);
  const authText = flattened(401, F.BODY_401_INVALID_API_KEY_INVALID_API_KEY);
  const disabledText = flattened(403, F.BODY_403_API_KEY_DISABLED);
  const throttleText = flattened(429, F.BODY_429_UPSTREAM_REQUEST_REJECTED_CLUSTER_RPM_RATE);

  test("appends a persistent quota entry in the TUI", () => {
    const { pi, handlers } = fakePi();
    tokenPlanExtension(pi);
    const result = run(
      handlers,
      "turn_end",
      { outcome: "error", message: errored(quotaText).message, entries: [] },
      { hasUI: true },
    );
    assert.equal(result.entries.length, 1);
    assert.equal(result.entries[0].type, "custom_message");
    assert.equal(result.entries[0].customType, `${PROVIDER_ID}-quota-help`);
    assert.match(result.entries[0].content, /墨点/);
    assert.match(result.entries[0].content, /intern-s2/);
  });

  test("appends an auth entry for a rejected key", () => {
    const { pi, handlers } = fakePi();
    tokenPlanExtension(pi);
    const result = run(
      handlers,
      "turn_end",
      { outcome: "error", message: errored(authText).message, entries: [] },
      { hasUI: true },
    );
    assert.equal(result.entries[0].customType, `${PROVIDER_ID}-auth-help`);
    assert.match(result.entries[0].content, new RegExp(`/login ${PROVIDER_ID}`));
  });

  test("does not stack a second entry on a re-emit", () => {
    const { pi, handlers } = fakePi();
    tokenPlanExtension(pi);
    const existing = [{ type: "custom_message", customType: `${PROVIDER_ID}-quota-help`, content: "already there" }];
    assert.equal(
      run(
        handlers,
        "turn_end",
        { outcome: "error", message: errored(quotaText).message, entries: existing },
        { hasUI: true },
      ),
      undefined,
    );
  });

  test("stays silent in print mode — an entry after an error makes `pi -p` print nothing", () => {
    const { pi, handlers } = fakePi();
    tokenPlanExtension(pi);
    assert.equal(
      run(handlers, "turn_end", { outcome: "error", message: errored(quotaText).message, entries: [] }, { hasUI: false }),
      undefined,
    );
  });

  test("stays silent for a successful turn, another provider, or a transient throttle", () => {
    const { pi, handlers } = fakePi();
    tokenPlanExtension(pi);
    const message = errored(quotaText).message;
    assert.equal(run(handlers, "turn_end", { outcome: "stop", message, entries: [] }, { hasUI: true }), undefined);
    assert.equal(
      run(handlers, "turn_end", { outcome: "error", message: { ...message, provider: "openai" }, entries: [] }, { hasUI: true }),
      undefined,
    );
    const throttled = errored(flattened(429, F.BODY_429_UPSTREAM_REQUEST_REJECTED_CLUSTER_RPM_RATE)).message;
    assert.equal(run(handlers, "turn_end", { outcome: "error", message: throttled, entries: [] }, { hasUI: true }), undefined);
  });
});
