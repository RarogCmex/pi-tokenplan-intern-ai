/**
 * Live discovery: parsing the gateway's OpenRouter-style listing, the
 * unknowns-only overlay, and the never-throw contract of `fetchModels`.
 *
 * The listing fixture is the recorded body from 2026-10-08
 * (`research/probes/2026-10-08-get-v1-models.json`, copied verbatim to
 * `test/fixtures/models-listing.json`), not a hand-written approximation — the
 * gateway's schema has quirks a synthetic fixture would not have.
 */

import assert from "node:assert/strict";
import test, { describe } from "node:test";
import { readFileSync } from "node:fs";
import type { RefreshModelsContext } from "@earendil-works/pi-ai";
import { CATALOG_BY_ID } from "../catalog.ts";
import {
  buildOverlay,
  fetchTokenPlanModels,
  MAX_PLAUSIBLE_WINDOW,
  parseListing,
  resolveDiscoveryKey,
} from "../discovery.ts";
import { DEFAULT_BASE_URL, PROVIDER_ID, UNKNOWN_MODEL_DEFAULTS } from "../models.ts";

const LISTING = JSON.parse(
  readFileSync(new URL("./fixtures/models-listing.json", import.meta.url), "utf8"),
);

function context(overrides: Partial<RefreshModelsContext> = {}): RefreshModelsContext {
  return {
    allowNetwork: true,
    signal: new AbortController().signal,
    publish: async () => true,
    ...overrides,
  } as RefreshModelsContext;
}

const stubFetch = (body: unknown, status = 200) =>
  (async () =>
    new Response(typeof body === "string" ? body : JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    })) as unknown as typeof fetch;

const env = (values: Record<string, string | undefined>) => (name: string) => values[name];

describe("parseListing against the recorded body", () => {
  const parsed = parseListing(LISTING);

  test("returns all thirteen ids, in listing order, with names", () => {
    assert.equal(parsed.length, 13);
    assert.deepEqual(
      parsed.map((m) => m.id),
      LISTING.data.map((m: { id: string }) => m.id),
    );
    assert.equal(parsed.find((m) => m.id === "intern-s2")!.name, "书生-S2");
  });

  test("reads the window out of the text input modality", () => {
    assert.equal(parsed.find((m) => m.id === "intern-s2")!.contextWindow, 262_144);
    assert.equal(parsed.find((m) => m.id === "glm-5.3")!.contextWindow, 1_048_576);
    assert.equal(parsed.find((m) => m.id === "Atria-Dawn-Preview")!.contextWindow, 524_288);
  });

  test("counts an image modality only on an exact `image` type", () => {
    // deepseek-v4-flash-0731's listing row is `["text","文本"]` — the same
    // modality twice, the second in Chinese (measured gateway data bug). It must
    // not be read as an extra capability, and it must not break the text parse.
    const flash = parsed.find((m) => m.id === "deepseek-v4-flash-0731")!;
    assert.equal(flash.image, false);
    assert.equal(flash.contextWindow, 1_048_576);

    assert.equal(parsed.find((m) => m.id === "intern-s2")!.image, true);
    assert.equal(parsed.find((m) => m.id === "Atria-Dawn-Preview")!.image, false);
    assert.deepEqual(
      parsed.filter((m) => m.image).map((m) => m.id).sort(),
      ["Agents-A1", "Sage-A1.5", "deepseek-v4-flash-vision", "deepseek-v4.1-flash-1017", "intern-s2", "kimi-k2.6", "qwen3.8-27b"],
    );
  });

  test("reports readiness from is_ready, defaulting to ready", () => {
    for (const model of parsed) assert.equal(model.ready, true);
  });
});

describe("parseListing robustness", () => {
  test("returns [] for shapes that are not a listing", () => {
    assert.deepEqual(parseListing(undefined), []);
    assert.deepEqual(parseListing(null), []);
    assert.deepEqual(parseListing("nope"), []);
    assert.deepEqual(parseListing([]), []);
    assert.deepEqual(parseListing({ object: "list" }), []);
    assert.deepEqual(parseListing({ data: "nope" }), []);
    assert.deepEqual(parseListing({ data: [1, null, "x", {}] }), []);
  });

  test("skips entries without a usable id and de-duplicates", () => {
    const parsed = parseListing({
      data: [
        { id: "a" },
        { id: "a" },
        { id: "  b  " },
        { id: "" },
        { id: 42 },
        { name: "no id" },
      ],
    });
    assert.deepEqual(
      parsed.map((m) => m.id),
      ["a", "b"],
    );
  });

  test("drops an absurd window instead of publishing it", () => {
    const parsed = parseListing({
      data: [
        { id: "huge", input_modalities: [{ type: "text", supported_inputs: { max_context_length: { value: 1e12 } } }] },
        { id: "negative", input_modalities: [{ type: "text", supported_inputs: { max_context_length: { value: -5 } } }] },
        { id: "string", input_modalities: [{ type: "text", supported_inputs: { max_context_length: { value: "262144" } } }] },
      ],
    });
    assert.equal(parsed.find((m) => m.id === "huge")!.contextWindow, null);
    assert.equal(parsed.find((m) => m.id === "negative")!.contextWindow, null);
    assert.equal(parsed.find((m) => m.id === "string")!.contextWindow, null);
    assert.ok(MAX_PLAUSIBLE_WINDOW > 1_048_576);
  });

  test("falls back to the output modality's max_length when no input window is given", () => {
    const parsed = parseListing({
      data: [{ id: "out-only", output_modalities: [{ type: "text", max_length: { value: 32_768 } }] }],
    });
    assert.equal(parsed[0]!.contextWindow, 32_768);
  });

  test("honours is_ready: false", () => {
    const parsed = parseListing({ data: [{ id: "not-ready", is_ready: false }, { id: "ready", is_ready: true }] });
    assert.equal(parsed.find((m) => m.id === "not-ready")!.ready, false);
    assert.equal(parsed.find((m) => m.id === "ready")!.ready, true);
  });
});

describe("buildOverlay", () => {
  test("is unknowns-only: every curated id keeps its measured values", () => {
    const overlay = buildOverlay(parseListing(LISTING), DEFAULT_BASE_URL);
    assert.deepEqual(overlay, []);
  });

  test("would not let the listing's wrong Atria window override the curated one", () => {
    // The listing says 524288; the gateway rejects max_tokens 262144 for that
    // model. This is the concrete reason the overlay is unknowns-only.
    const curated = CATALOG_BY_ID.get("Atria-Dawn-Preview")!;
    assert.equal(curated.contextWindow, 196_608);
    const overlay = buildOverlay(
      [{ id: "Atria-Dawn-Preview", contextWindow: 524_288, image: false, ready: true }],
      DEFAULT_BASE_URL,
    );
    assert.deepEqual(overlay, []);
  });

  test("turns an unknown id into a conservative model using the listing's own numbers", () => {
    const overlay = buildOverlay(
      [
        { id: "brand-new", contextWindow: 131_072, image: true, ready: true },
        { id: "no-numbers", contextWindow: null, image: false, ready: true },
        { id: "not-ready", contextWindow: 131_072, image: false, ready: false },
      ],
      DEFAULT_BASE_URL,
    );
    assert.deepEqual(
      overlay.map((m) => m.id),
      ["brand-new", "no-numbers"],
    );
    assert.equal(overlay[0]!.contextWindow, 131_072);
    assert.deepEqual(overlay[0]!.input, ["text", "image"]);
    assert.equal(overlay[1]!.contextWindow, UNKNOWN_MODEL_DEFAULTS.contextWindow);
    for (const model of overlay) {
      assert.equal(model.provider, PROVIDER_ID);
      assert.equal(model.api, "openai-completions");
      assert.equal(model.reasoning, false);
      assert.deepEqual(model.cost, { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 });
    }
  });

  test("an unknown family id still gets a guessed window when the listing has none", () => {
    const overlay = buildOverlay([{ id: "glm-6", contextWindow: null, image: false, ready: true }], DEFAULT_BASE_URL);
    assert.equal(overlay[0]!.contextWindow, 1_048_576);
  });
});

describe("resolveDiscoveryKey", () => {
  test("prefers the refresh credential, then the plugin env var, then the platform's", () => {
    assert.equal(
      resolveDiscoveryKey(context({ credential: { type: "api_key", key: "sk_stored" } as never }), env({})),
      "sk_stored",
    );
    assert.equal(
      resolveDiscoveryKey(
        context(),
        env({ TOKENPLAN_INTERN_AI_API_KEY: "sk_plugin", TOKENPLAN_API_KEY: "sk_platform" }),
      ),
      "sk_plugin",
    );
    assert.equal(resolveDiscoveryKey(context(), env({ TOKENPLAN_API_KEY: "sk_platform" })), "sk_platform");
    assert.equal(resolveDiscoveryKey(context(), env({})), undefined);
  });

  test("trims whitespace on both paths (a pasted newline looks like a revoked key)", () => {
    assert.equal(
      resolveDiscoveryKey(context({ credential: { type: "api_key", key: "  sk_stored\n" } as never }), env({})),
      "sk_stored",
    );
    assert.equal(resolveDiscoveryKey(context(), env({ TOKENPLAN_API_KEY: " sk_env " })), "sk_env");
  });

  test("ignores a credential that is not an api_key", () => {
    assert.equal(
      resolveDiscoveryKey(context({ credential: { type: "oauth", accessToken: "x" } as never }), env({})),
      undefined,
    );
  });
});

describe("fetchTokenPlanModels never throws and never empties the picker", () => {
  test("returns [] when network is not allowed (offline start)", async () => {
    const result = await fetchTokenPlanModels(DEFAULT_BASE_URL, context({ allowNetwork: false }), 1000, stubFetch(LISTING));
    assert.deepEqual(result, []);
  });

  test("returns [] when the caller's signal is already aborted", async () => {
    const controller = new AbortController();
    controller.abort();
    const result = await fetchTokenPlanModels(DEFAULT_BASE_URL, context({ signal: controller.signal }), 1000, stubFetch(LISTING));
    assert.deepEqual(result, []);
  });

  test("returns [] with no credential, without dialing out", async () => {
    let called = 0;
    const result = await fetchTokenPlanModels(DEFAULT_BASE_URL, context(), 1000, (async () => {
      called++;
      return new Response("{}", { status: 200 });
    }) as unknown as typeof fetch);
    assert.deepEqual(result, []);
    assert.equal(called, 0, "the listing needs a key; without one there is nothing to ask");
  });

  test("returns [] on a 401 (a revoked key must not empty the catalog)", async () => {
    const result = await fetchTokenPlanModels(
      DEFAULT_BASE_URL,
      context({ credential: { type: "api_key", key: "sk_dead" } as never }),
      1000,
      stubFetch({ error: { code: "invalid_api_key" } }, 401),
    );
    assert.deepEqual(result, []);
  });

  test("returns [] when fetch throws (this is what the no-network guard causes)", async () => {
    const result = await fetchTokenPlanModels(
      DEFAULT_BASE_URL,
      context({ credential: { type: "api_key", key: "sk_x" } as never }),
      1000,
    );
    assert.deepEqual(result, []);
  });

  test("returns [] on a malformed body rather than throwing", async () => {
    const result = await fetchTokenPlanModels(
      DEFAULT_BASE_URL,
      context({ credential: { type: "api_key", key: "sk_x" } as never }),
      1000,
      stubFetch("<html>not json</html>"),
    );
    assert.deepEqual(result, []);
  });

  test("sends the key as a Bearer token to <base>/models and overlays unknown ids", async () => {
    let url: string | undefined;
    let auth: string | undefined;
    const body = {
      data: [...LISTING.data, { id: "brand-new-model", name: "Brand New", input_modalities: [{ type: "text", supported_inputs: { max_context_length: { value: 65_536 } } }], is_ready: true }],
    };
    const result = await fetchTokenPlanModels(
      `${DEFAULT_BASE_URL}/`,
      context({ credential: { type: "api_key", key: "sk_live" } as never }),
      1000,
      (async (u: unknown, init?: { headers?: Record<string, string> }) => {
        url = String(u);
        auth = init?.headers?.Authorization;
        return new Response(JSON.stringify(body), { status: 200 });
      }) as unknown as typeof fetch,
    );
    assert.equal(url, `${DEFAULT_BASE_URL}/models`);
    assert.equal(auth, "Bearer sk_live");
    assert.deepEqual(
      result.map((m) => m.id),
      ["brand-new-model"],
    );
    assert.equal(result[0]!.contextWindow, 65_536);
  });
});
