/**
 * Provider assembly and auth.
 *
 * The interesting part is `checkKey`: `/login` validates the entered key with
 * `GET /v1/models`, which the platform documents as free
 * (`api-reference/02-list-models.md`: 调用该接口不扣减墨点额度) and which was
 * measured returning 200 with a key and 401 without one. So a dead key is caught
 * before any generation is billed — and an *inconclusive* probe is reported as
 * inconclusive, never as a failure, because a gateway hiccup must not turn a
 * working key away.
 */

import assert from "node:assert/strict";
import test, { describe, afterEach } from "node:test";
import type { AuthContext, ProviderAuthInteraction, ProviderStreams } from "@earendil-works/pi-ai";
import { CATALOG } from "../catalog.ts";
import { API_KEY_ENV_VARS, BASE_URL_ENV_VAR, DEFAULT_BASE_URL, PROVIDER_ID, PROVIDER_NAME, resolveBaseUrl } from "../models.ts";
import { buildTokenPlanProvider, checkKey, CONSOLE_URL, tokenPlanApiKeyAuth } from "../provider.ts";

const unused: ProviderStreams = {
  stream: () => {
    throw new Error("not used");
  },
  streamSimple: () => {
    throw new Error("not used");
  },
};

/** One throwing stub for both surfaces: these tests assert wiring, not streaming. */
const unusedApis = { "openai-completions": unused, "openai-responses": unused };

const LISTING = { object: "list", total_count: 13, data: CATALOG.map((e) => ({ id: e.id, object: "model" })) };

const stub = (status: number, body: unknown = LISTING) =>
  (async () =>
    new Response(typeof body === "string" ? body : JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    })) as unknown as typeof fetch;

function authContext(env: Record<string, string>): AuthContext {
  return {
    env: async (name: string) => env[name],
    fileExists: async () => false,
  };
}

function interaction(entered: string): ProviderAuthInteraction & {
  notifications: { type: string; message: string; links?: readonly { url: string; label?: string }[] }[];
} {
  const notifications: { type: string; message: string; links?: readonly { url: string; label?: string }[] }[] = [];
  return {
    signal: new AbortController().signal,
    notifications,
    notify: (event: { type: string; message: string; links?: readonly { url: string; label?: string }[] }) => {
      notifications.push({ type: event.type, message: event.message, links: event.links });
    },
    prompt: async () => entered,
  } as never;
}

describe("resolveBaseUrl", () => {
  const realEnv = process.env[BASE_URL_ENV_VAR];
  afterEach(() => {
    if (realEnv === undefined) delete process.env[BASE_URL_ENV_VAR];
    else process.env[BASE_URL_ENV_VAR] = realEnv;
  });

  test("defaults to the OpenAI-compatible endpoint, /v1 included", () => {
    assert.equal(resolveBaseUrl(() => undefined), DEFAULT_BASE_URL);
    assert.equal(DEFAULT_BASE_URL, "https://discovery-api.intern-ai.org.cn/v1");
  });

  test("honours an override, trimmed and without trailing slashes", () => {
    assert.equal(
      resolveBaseUrl(() => "  https://mirror.example/v1//  "),
      "https://mirror.example/v1",
    );
  });

  test("reads the override from the environment by default", () => {
    process.env[BASE_URL_ENV_VAR] = "https://from-env.example/v1";
    assert.equal(resolveBaseUrl(), "https://from-env.example/v1");
    delete process.env[BASE_URL_ENV_VAR];
    assert.equal(resolveBaseUrl(), DEFAULT_BASE_URL);
  });
});

describe("checkKey — the free validation call", () => {
  test("reports success and the model count on a 200", async () => {
    const result = await checkKey("sk_test", DEFAULT_BASE_URL, 1000, stub(200));
    assert.deepEqual(result, { ok: true, status: 200, models: 13 });
  });

  test("reports a decisive rejection on 401 and 403", async () => {
    assert.deepEqual(await checkKey("sk_bad", DEFAULT_BASE_URL, 1000, stub(401, { error: { code: "invalid_api_key" } })), {
      ok: false,
      status: 401,
    });
    assert.deepEqual(await checkKey("sk_off", DEFAULT_BASE_URL, 1000, stub(403, {})), { ok: false, status: 403 });
  });

  test("reports inconclusive (null) on a server error, a timeout and a thrown fetch", async () => {
    assert.equal(await checkKey("sk_x", DEFAULT_BASE_URL, 1000, stub(500, {})), null);
    assert.equal(await checkKey("sk_x", DEFAULT_BASE_URL, 1000, stub(503, {})), null);
    // No fetchImpl: the no-network preload throws, which is exactly the
    // "gateway unreachable" case.
    assert.equal(await checkKey("sk_x", DEFAULT_BASE_URL, 200), null);
  });

  test("tolerates a 200 whose body is not the expected shape", async () => {
    assert.deepEqual(await checkKey("sk_x", DEFAULT_BASE_URL, 1000, stub(200, { unexpected: true })), {
      ok: true,
      status: 200,
      models: undefined,
    });
    assert.equal(await checkKey("sk_x", DEFAULT_BASE_URL, 1000, stub(200, "<html>")), null);
  });

  test("hits <base>/models with a Bearer header and no body (so nothing can be billed)", async () => {
    let seen: { url?: string; method?: string; auth?: string; body?: unknown } = {};
    const result = await checkKey("sk_live", "https://mirror.example/v1/", 1000, (async (url: unknown, init?: RequestInit) => {
      seen = {
        url: String(url),
        method: init?.method,
        auth: (init?.headers as Record<string, string>)?.Authorization,
        body: init?.body,
      };
      return new Response(JSON.stringify(LISTING), { status: 200 });
    }) as unknown as typeof fetch);
    assert.equal(result?.ok, true);
    assert.equal(seen.url, "https://mirror.example/v1/models");
    assert.equal(seen.method, undefined, "a GET must not become a POST");
    assert.equal(seen.auth, "Bearer sk_live");
    assert.equal(seen.body, undefined);
  });
});

describe("api key auth", () => {
  const auth = tokenPlanApiKeyAuth(DEFAULT_BASE_URL, stub(200));

  test("is named for the /login list", () => {
    assert.equal(auth.name, "TokenPlan (书生·端砚) API key");
  });

  test("login points at the console before prompting, and explains the shared balance", async () => {
    const ui = interaction("sk_test");
    const credential = await auth.login!(ui);
    assert.deepEqual(credential, { type: "api_key", key: "sk_test" });
    assert.deepEqual(ui.notifications[0]!.links, [{ url: CONSOLE_URL, label: "书生·端砚 TokenPlan console" }]);
    assert.match(ui.notifications[0]!.message, /share one 墨点 balance/);
  });

  test("login reports the model count from the free validation call", async () => {
    const ui = interaction("sk_test");
    await auth.login!(ui);
    const last = ui.notifications[ui.notifications.length - 1]!;
    assert.match(last.message, /13 model/);
    assert.match(last.message, /nothing spent/);
  });

  test("login trims a pasted key and refuses an empty one", async () => {
    const credential = await auth.login!(interaction("  sk_test\n"));
    assert.equal(credential.key, "sk_test");
    await assert.rejects(() => auth.login!(interaction("   \n")), /No API key entered/);
  });

  test("login warns about an unexpected shape but still saves it", async () => {
    const ui = interaction("some-other-format");
    const credential = await auth.login!(ui);
    assert.equal(credential.key, "some-other-format");
    assert.match(
      ui.notifications.map((n) => n.message).join("\n"),
      /does not look like a TokenPlan key/,
    );
  });

  test("login accepts the real key shape without a shape warning", async () => {
    const ui = interaction(`sk-${"a1".repeat(32)}`);
    await auth.login!(ui);
    assert.equal(
      ui.notifications.some((n) => /does not look like/.test(n.message)),
      false,
    );
  });

  test("login rejects a key the gateway decisively refuses, and says where to look", async () => {
    const rejecting = tokenPlanApiKeyAuth(DEFAULT_BASE_URL, stub(401, { error: { code: "invalid_api_key" } }));
    await assert.rejects(() => rejecting.login!(interaction("sk_dead")), /was rejected by .*HTTP 401/s);
    await assert.rejects(() => rejecting.login!(interaction("sk_dead")), (err: Error) => {
      assert.ok(err.message.includes(CONSOLE_URL));
      return true;
    });
  });

  test("login saves an unverifiable key with a warning instead of refusing it", async () => {
    const unreachable = tokenPlanApiKeyAuth(DEFAULT_BASE_URL, stub(503, {}));
    const ui = interaction("sk_maybe");
    const credential = await unreachable.login!(ui);
    assert.equal(credential.key, "sk_maybe");
    assert.match(
      ui.notifications.map((n) => n.message).join("\n"),
      /saved unverified/,
    );
  });

  test("resolve prefers the stored credential and trims it", async () => {
    const result = await auth.resolve({
      ctx: authContext({ [API_KEY_ENV_VARS[1]]: "sk_from_env" }),
      credential: { type: "api_key", key: "  sk_stored \n" },
      signal: new AbortController().signal,
    });
    assert.equal(result?.auth.apiKey, "sk_stored");
  });

  test("resolve falls back to either env var, plugin-prefixed first", async () => {
    const both = await auth.resolve({
      ctx: authContext({ [API_KEY_ENV_VARS[0]]: " sk_plugin ", [API_KEY_ENV_VARS[1]]: "sk_platform" }),
      signal: new AbortController().signal,
    });
    assert.equal(both?.auth.apiKey, "sk_plugin");

    const platformOnly = await auth.resolve({
      ctx: authContext({ [API_KEY_ENV_VARS[1]]: "sk_platform" }),
      signal: new AbortController().signal,
    });
    assert.equal(platformOnly?.auth.apiKey, "sk_platform");
    assert.equal(platformOnly?.source, API_KEY_ENV_VARS[1]);
  });

  test("resolve reports unconfigured when neither source has a key", async () => {
    const result = await auth.resolve({ ctx: authContext({}), signal: new AbortController().signal });
    assert.equal(result?.auth.apiKey, undefined);
  });
});

describe("buildTokenPlanProvider", () => {
  test("registers one provider, on the completions surface only", () => {
    const provider = buildTokenPlanProvider(unusedApis, DEFAULT_BASE_URL, stub(200));
    assert.equal(provider.id, PROVIDER_ID);
    assert.equal(provider.name, PROVIDER_NAME);
    assert.equal(provider.baseUrl, DEFAULT_BASE_URL);
    // createProvider turns the config's `fetchModels` into the Provider's
    // `refreshModels`; that is the seam pi calls to overlay the live listing.
    assert.equal(typeof provider.refreshModels, "function");
    assert.equal(typeof provider.filterModels, "undefined", "no entitlement filter in 0.1.x — see README § Non-goals");
  });

  test("serves the curated catalog synchronously, each model pinned to one surface", () => {
    const provider = buildTokenPlanProvider(unusedApis, DEFAULT_BASE_URL, stub(200));
    const models = provider.getModels();
    assert.equal(models.length, CATALOG.length);
    for (const model of models) {
      assert.equal(model.provider, PROVIDER_ID);
      assert.equal(model.baseUrl, DEFAULT_BASE_URL);
      assert.ok(
        model.api === "openai-completions" || model.api === "openai-responses",
        `${model.id}: unexpected api ${model.api}`,
      );
      // The pinning must follow the measured support matrix, not a guess.
      const entry = CATALOG.find((e) => e.id === model.id)!;
      assert.equal(
        model.api,
        entry.surfaces.responses ? "openai-responses" : "openai-completions",
        `${model.id}: surface does not match the catalog's measured support`,
      );
    }
    const responses = models.filter((m) => m.api === "openai-responses").map((m) => m.id);
    assert.equal(responses.length, 11, `expected eleven Responses-capable models, got ${responses.join(", ")}`);
  });

  test("carries api-key auth with both a login and a resolve path", () => {
    const provider = buildTokenPlanProvider(unusedApis, DEFAULT_BASE_URL, stub(200));
    assert.ok(provider.auth.apiKey, "api-key auth must be present");
    assert.equal(typeof provider.auth.apiKey!.login, "function");
    assert.equal(typeof provider.auth.apiKey!.resolve, "function");
  });

  test("TOKENPLAN_INTERN_AI_SURFACE=chat moves all thirteen back to Chat Completions", () => {
    // The escape hatch: Responses is stateless, has a 16-token output floor and
    // reports `incomplete` rather than a finish reason, so a one-env-var downgrade
    // beats a release if one of those bites.
    const real = process.env.TOKENPLAN_INTERN_AI_SURFACE;
    process.env.TOKENPLAN_INTERN_AI_SURFACE = "chat";
    try {
      const provider = buildTokenPlanProvider(unusedApis, DEFAULT_BASE_URL, stub(200));
      const models = provider.getModels();
      assert.equal(models.length, CATALOG.length);
      for (const model of models) assert.equal(model.api, "openai-completions", model.id);
    } finally {
      if (real === undefined) delete process.env.TOKENPLAN_INTERN_AI_SURFACE;
      else process.env.TOKENPLAN_INTERN_AI_SURFACE = real;
    }
  });

  test("threads a base URL override through to every model", () => {
    const provider = buildTokenPlanProvider(unusedApis, "https://mirror.example/v1", stub(200));
    for (const model of provider.getModels()) assert.equal(model.baseUrl, "https://mirror.example/v1");
  });
});
