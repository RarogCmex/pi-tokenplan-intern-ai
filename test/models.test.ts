/**
 * Catalog → pi `Model` conversion.
 *
 * The point of this file is the flags: every `compat` value in `models.ts` exists
 * to change bytes on the wire or to stop pi from offering a control that does not
 * exist, and each was decided by a measurement recorded in
 * `research/probes/ledger-2026-10-08.json`. `test/wire-format.test.ts` asserts the
 * bytes; this file asserts the model objects pi is handed.
 */

import assert from "node:assert/strict";
import test, { describe } from "node:test";
import { CATALOG, CATALOG_BY_ID, PUBLISHED_MAX_TOKENS } from "../catalog.ts";
import {
  API_KEY_ENV_VARS,
  buildModels,
  CHAT_COMPAT,
  RESPONSES_COMPAT,
  resolveApi,
  resolveSurfacePreference,
  SURFACE_ENV_VAR,
  DEFAULT_BASE_URL,
  entryToModel,
  guessContext,
  inkPerUsd,
  inkToUsd,
  PROVIDER_ID,
  toCost,
  UNKNOWN_MODEL_DEFAULTS,
  unknownModelToModel,
  ZERO_COST,
  resolveBaseUrl,
} from "../models.ts";

const env = (values: Record<string, string | undefined>) => (name: string) => values[name];

describe("provider identity", () => {
  test("the provider id is the disambiguated one", () => {
    // "Token Plan" is also the name of unrelated Alibaba Bailian and Tencent
    // TokenHub products with their own base URLs and key formats, and pi itself
    // ships `qwen-token-plan`. The platform's own OpenClaw guide picks
    // `tokenplan-intern` for the same reason.
    assert.equal(PROVIDER_ID, "tokenplan-intern-ai");
    assert.ok(!/^(tokenplan|token-plan)$/.test(PROVIDER_ID));
    assert.equal(DEFAULT_BASE_URL, "https://discovery-api.intern-ai.org.cn/v1");
    assert.deepEqual([...API_KEY_ENV_VARS], ["TOKENPLAN_INTERN_AI_API_KEY", "TOKENPLAN_API_KEY"]);
  });

  test("the base URL ends in /v1, because the Anthropic one does not", () => {
    assert.match(DEFAULT_BASE_URL, /\/v1$/);
  });
});

describe("buildModels", () => {
  const models = buildModels(DEFAULT_BASE_URL);

  test("one chat model per catalog entry, each pinned to a surface it was measured to serve", () => {
    assert.equal(models.length, CATALOG.length);
    for (const model of models) {
      assert.equal(model.provider, PROVIDER_ID);
      assert.equal(model.baseUrl, DEFAULT_BASE_URL);
      assert.equal(model.type ?? "chat", "chat");
      assert.ok(model.api === "openai-completions" || model.api === "openai-responses", model.api);
      assert.equal(
        model.api,
        CATALOG_BY_ID.get(model.id)!.surfaces.responses ? "openai-responses" : "openai-completions",
        `${model.id}: api must follow the measured support matrix`,
      );
    }
    assert.equal(models.filter((m) => m.api === "openai-responses").length, 11);
    assert.equal(models.filter((m) => m.api === "openai-completions").length, 2);
  });

  test("no model claims reasoning, and none carries a thinking level map", () => {
    for (const model of models) {
      assert.equal(model.reasoning, false, `${model.id}: the gateway has no thinking control`);
      assert.equal(model.thinkingLevelMap, undefined, model.id);
    }
  });

  test("windows, maxTokens and modalities come from the catalog unchanged", () => {
    for (const model of models) {
      const entry = CATALOG_BY_ID.get(model.id)!;
      assert.equal(model.contextWindow, entry.contextWindow, model.id);
      assert.equal(model.maxTokens, entry.maxTokens, model.id);
      assert.deepEqual(model.input, entry.input, model.id);
    }
  });

  test("the base URL is threaded through, trailing slash stripped by resolveBaseUrl", () => {
    const built = buildModels("https://example.invalid/v1");
    assert.equal(built[0]!.baseUrl, "https://example.invalid/v1");
    assert.equal(resolveBaseUrl(env({ TOKENPLAN_INTERN_AI_BASE_URL: "https://mirror.example/v1///" })), "https://mirror.example/v1");
    assert.equal(resolveBaseUrl(env({})), DEFAULT_BASE_URL);
    assert.equal(resolveBaseUrl(env({ TOKENPLAN_INTERN_AI_BASE_URL: "   " })), DEFAULT_BASE_URL);
  });

  test("each model gets its own compat object, so a mutation cannot leak", () => {
    const a = models[0]!;
    const b = models[1]!;
    assert.notEqual(a.compat, b.compat);
    assert.deepEqual(a.compat, CHAT_COMPAT);
  });
});

describe("compat flags", () => {
  test("the four auto-detected defaults that measurement overruled are pinned", () => {
    // pi-ai 1.1.0 detectCompat() classifies this host as a vanilla OpenAI
    // endpoint, which would send `max_completion_tokens`, `role: developer`,
    // `store` and (with a long cache retention) `prompt_cache_key`.
    assert.equal(CHAT_COMPAT.maxTokensField, "max_tokens");
    assert.equal(CHAT_COMPAT.supportsDeveloperRole, false); // measured: 422
    assert.equal(CHAT_COMPAT.supportsReasoningEffort, false); // docs forbid, measured ignored
    assert.equal(CHAT_COMPAT.supportsStore, false); // undocumented, measured ignored
    assert.equal(CHAT_COMPAT.supportsLongCacheRetention, false); // no cache params documented
  });

  test("the flags that were verified true stay true", () => {
    assert.equal(CHAT_COMPAT.supportsUsageInStreaming, true); // usage arrived in-stream
    assert.equal(CHAT_COMPAT.supportsFinishReason, true); // finish_reason arrived in-stream
  });

  test("nothing asks pi to reshape reasoning or tool results", () => {
    assert.equal(CHAT_COMPAT.requiresThinkingAsText, false);
    assert.equal(CHAT_COMPAT.requiresReasoningContentOnAssistantMessages, false);
    assert.equal(CHAT_COMPAT.requiresToolResultName, false);
    assert.equal(CHAT_COMPAT.requiresAssistantAfterToolResult, false);
    assert.equal(CHAT_COMPAT.supportsStrictMode, false);
    assert.equal(CHAT_COMPAT.supportsOpenAIGrammarTools, false);
    assert.equal(CHAT_COMPAT.supportsMidConvoSystemMessages, false);
  });

  test("no thinking format is selected — every pi thinkingFormat would emit a parameter", () => {
    // zai/qwen/chat-template branches in pi-ai are not guarded by
    // thinkingLevelMap, so picking one on a gateway that forbids thinking
    // parameters would send them anyway.
    assert.equal(CHAT_COMPAT.thinkingFormat, undefined);
    assert.equal(CHAT_COMPAT.thinkingTokenBudgetField, undefined);
    assert.equal(CHAT_COMPAT.supportsThinkingTokenBudget, undefined);
  });

  test("no prompt-cache declaration (it would make pi send billed warming requests)", () => {
    assert.equal(CHAT_COMPAT.cacheControlFormat, undefined);
    for (const model of buildModels(DEFAULT_BASE_URL)) assert.equal(model.promptCache, undefined);
  });
});

describe("responses compat flags", () => {
  test("suppress every cache field that a flag can suppress", () => {
    // `prompt_cache_retention: "24h"` and `prompt_cache_options` are both gated on
    // these two flags in pi-ai 1.1.0 (openai-responses.js:76-89).
    assert.equal(RESPONSES_COMPAT.supportsLongCacheRetention, false);
    assert.equal(RESPONSES_COMPAT.supportsExplicitPromptCacheMode, false);
  });

  test("keeps max_output_tokens on, because the route enforces it and has a floor", () => {
    assert.equal(RESPONSES_COMPAT.supportsMaxOutputTokens, true);
  });

  test("leaves the OpenAI-side extras off", () => {
    assert.equal(RESPONSES_COMPAT.supportsStrictMode, false);
    assert.equal(RESPONSES_COMPAT.supportsOpenAIGrammarTools, false);
    assert.equal(RESPONSES_COMPAT.supportsAdditionalTools, false);
    assert.equal(RESPONSES_COMPAT.supportsToolSearch, false);
    assert.equal(RESPONSES_COMPAT.supportsDeveloperRole, false);
    assert.equal(RESPONSES_COMPAT.supportsMidConvoSystemMessages, false);
  });

  test("the two surfaces do not share a compat object", () => {
    // They are different interfaces: a chat flag on a Responses model is dead
    // weight, and a Responses flag on a chat model is a type error.
    const byApi = new Map(buildModels(DEFAULT_BASE_URL).map((m) => [m.id, m]));
    assert.deepEqual(byApi.get("intern-s2")!.compat, CHAT_COMPAT);
    assert.deepEqual(byApi.get("Atria-Dawn-Preview")!.compat, RESPONSES_COMPAT);
    assert.notDeepEqual(CHAT_COMPAT, RESPONSES_COMPAT);
  });
});

describe("surface preference", () => {
  const env = (values: Record<string, string | undefined>) => (name: string) => values[name];

  test("defaults to Responses and accepts an explicit downgrade to chat", () => {
    assert.equal(resolveSurfacePreference(env({})), "responses");
    assert.equal(resolveSurfacePreference(env({ [SURFACE_ENV_VAR]: "responses" })), "responses");
    assert.equal(resolveSurfacePreference(env({ [SURFACE_ENV_VAR]: "chat" })), "chat");
    assert.equal(resolveSurfacePreference(env({ [SURFACE_ENV_VAR]: "completions" })), "chat");
    assert.equal(resolveSurfacePreference(env({ [SURFACE_ENV_VAR]: " CHAT " })), "chat");
    assert.equal(resolveSurfacePreference(env({ [SURFACE_ENV_VAR]: "nonsense" })), "responses");
  });

  test("resolveApi only ever picks Responses for a model the gateway serves it for", () => {
    for (const entry of CATALOG) {
      assert.equal(resolveApi(entry, "responses"), entry.surfaces.responses ? "openai-responses" : "openai-completions", entry.id);
      assert.equal(resolveApi(entry, "chat"), "openai-completions", entry.id);
    }
  });

  test("chat preference moves all ten to Chat Completions", () => {
    const models = buildModels(DEFAULT_BASE_URL, 0, "chat");
    for (const model of models) assert.equal(model.api, "openai-completions", model.id);
  });
});

describe("currency", () => {
  test("pi gets zeros by default: 墨点 has no published fiat rate", () => {
    assert.equal(inkPerUsd(env({})), 0);
    assert.equal(inkPerUsd(env({ TOKENPLAN_INK_PER_USD: "0" })), 0);
    assert.equal(inkPerUsd(env({ TOKENPLAN_INK_PER_USD: "-3" })), 0);
    assert.equal(inkPerUsd(env({ TOKENPLAN_INK_PER_USD: "abc" })), 0);
    for (const model of buildModels(DEFAULT_BASE_URL)) {
      assert.deepEqual(model.cost, { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, model.id);
    }
  });

  test("an operator-supplied rate converts, with cache-hit and cache-miss kept apart", () => {
    assert.equal(inkPerUsd(env({ TOKENPLAN_INK_PER_USD: "0.25" })), 0.25);
    const cost = toCost(CATALOG_BY_ID.get("glm-5.3")!.ink, 0.25);
    assert.equal(cost.input, 2); // 8 墨点/M miss × 0.25
    assert.equal(cost.output, 7); // 28 × 0.25
    assert.equal(cost.cacheRead, 0.5); // 2 × 0.25
    assert.equal(cost.cacheWrite, 0); // no cache-write rate is published
  });

  test("inkToUsd never produces a sub-microdollar rounding artifact or a negative", () => {
    assert.equal(inkToUsd(0, 0.25), 0);
    assert.equal(inkToUsd(0.0000004, 0.25), 0);
    assert.equal(inkToUsd(1, 0), 0);
  });

  test("a rate of zero means zero cost even for a paid model", () => {
    assert.deepEqual(toCost(CATALOG_BY_ID.get("glm-5.3")!.ink, 0), ZERO_COST);
  });
});

describe("unknown models", () => {
  test("get a conservative window, no price, and no reasoning claim", () => {
    const model = unknownModelToModel("brand-new-model", DEFAULT_BASE_URL);
    // Unknown ids go to Chat Completions even when the operator prefers Responses:
    // the listing does not say which surfaces a model serves, and Chat Completions
    // is the one all ten known models share.
    assert.equal(model.api, "openai-completions");
    assert.equal(model.id, "brand-new-model");
    assert.equal(model.name, "brand-new-model");
    assert.equal(model.contextWindow, UNKNOWN_MODEL_DEFAULTS.contextWindow);
    assert.equal(model.maxTokens, PUBLISHED_MAX_TOKENS);
    assert.deepEqual(model.input, ["text"]);
    assert.equal(model.reasoning, false);
    assert.deepEqual(model.cost, ZERO_COST);
  });

  test("accept a listing-supplied window and modality set", () => {
    const model = unknownModelToModel("another-one", DEFAULT_BASE_URL, 1_048_576, ["text", "image"]);
    assert.equal(model.contextWindow, 1_048_576);
    assert.deepEqual(model.input, ["text", "image"]);
    assert.deepEqual(model.cost, ZERO_COST);
  });

  test("the default unknown window is the smallest measured-accepted one, not the largest", () => {
    // 196608 is Atria's measured-accepted cap; an optimistic default would let pi
    // overfill a new model whose listing window is wrong, and this gateway's
    // over-cap answer on that model is a misleading 404 model_not_available.
    assert.equal(UNKNOWN_MODEL_DEFAULTS.contextWindow, 196_608);
    assert.ok(UNKNOWN_MODEL_DEFAULTS.contextWindow <= Math.min(...CATALOG.map((e) => e.contextWindow)));
  });

  test("family guessers cover the id prefixes actually seen", () => {
    assert.equal(guessContext("glm-6"), 1_048_576);
    assert.equal(guessContext("minimax-m4"), 1_048_576);
    assert.equal(guessContext("deepseek-v5-pro"), 1_048_576);
    assert.equal(guessContext("intern-s3"), 262_144);
    assert.equal(guessContext("kimi-k3"), 262_144);
    assert.equal(guessContext("qwen4-32b"), 262_144);
    assert.equal(guessContext("atria-dusk"), 262_144);
    assert.equal(guessContext("agents-a2"), 262_144);
    assert.equal(guessContext("something-else"), UNKNOWN_MODEL_DEFAULTS.contextWindow);
  });

  test("entryToModel is pure: same entry twice, equal but not identical objects", () => {
    const entry = CATALOG_BY_ID.get("intern-s2")!;
    const a = entryToModel(entry, DEFAULT_BASE_URL, 0);
    const b = entryToModel(entry, DEFAULT_BASE_URL, 0);
    assert.deepEqual(a, b);
    assert.notEqual(a, b);
    assert.notEqual(a.compat, b.compat);
  });
});
