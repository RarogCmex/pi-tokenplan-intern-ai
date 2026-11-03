/**
 * Catalog invariants.
 *
 * These are the assertions that keep the catalog honest as the platform moves:
 * the id set is cross-checked against the *recorded* listing snapshot, the
 * window/max_tokens relationship is checked against pi's own compaction reserve,
 * the free/paid split is checked against the price table, and the two places
 * where measurement overruled a document are pinned so a future edit cannot
 * silently revert them.
 */

import assert from "node:assert/strict";
import test, { describe } from "node:test";
import { readFileSync } from "node:fs";
import {
  CATALOG,
  CATALOG_BY_ID,
  inkCost,
  LIMITED_TIME_FREE_IDS,
  NO_THINKING_CONTROL,
  PUBLISHED_MAX_TOKENS,
} from "../catalog.ts";

/** pi's default `reserveTokens` (pi 1.4.0 `dist/core/settings-defaults.js:10`,
 *  read by `shouldCompact`, `dist/core/compaction/compaction.js:173-176`). The
 *  catalog's maxTokens is chosen to match it; see PUBLISHED_MAX_TOKENS. */
const PI_DEFAULT_RESERVE_TOKENS = 16_384;

const listing = JSON.parse(
  readFileSync(new URL("./fixtures/models-listing.json", import.meta.url), "utf8"),
) as { data: { id: string }[]; total_count: number };

describe("catalog shape", () => {
  test("has one entry per model the recorded listing returned", () => {
    assert.equal(CATALOG.length, 13);
    assert.equal(listing.total_count, 13);
    assert.deepEqual(
      [...CATALOG.map((e) => e.id)].sort(),
      [...listing.data.map((m) => m.id)].sort(),
    );
  });

  test("ids are unique and the lookup map agrees with the array", () => {
    const ids = CATALOG.map((e) => e.id);
    assert.equal(new Set(ids).size, ids.length);
    assert.equal(CATALOG_BY_ID.size, ids.length);
    for (const entry of CATALOG) assert.equal(CATALOG_BY_ID.get(entry.id), entry);
  });

  test("every entry carries provenance-shaped data (positive window, name, prices)", () => {
    for (const e of CATALOG) {
      assert.ok(Number.isFinite(e.contextWindow) && e.contextWindow > 0, `${e.id} window`);
      assert.ok(Number.isFinite(e.maxTokens) && e.maxTokens > 0, `${e.id} maxTokens`);
      assert.ok(e.name.length > 0, `${e.id} name`);
      for (const rate of [e.ink.hit, e.ink.miss, e.ink.out]) {
        assert.ok(Number.isFinite(rate) && rate >= 0, `${e.id} price`);
      }
      // A cache hit must never cost more than a miss, or the price table was
      // transcribed wrong.
      assert.ok(e.ink.hit <= e.ink.miss, `${e.id}: cache-hit rate above cache-miss rate`);
      assert.ok(e.surfaces.chatCompletions, `${e.id}: the only registered surface must be supported`);
    }
  });

  test("maxTokens fits pi's compaction reserve, so prompt + max_tokens stays inside the window", () => {
    // pi compacts at contextWindow − reserveTokens and sends max_tokens =
    // model.maxTokens. With maxTokens ≤ reserveTokens the sum never exceeds the
    // window at the compaction boundary, which is what keeps the *upstream*
    // prompt+output check (measured on qwen3.8-27b) from firing during normal use.
    assert.equal(PUBLISHED_MAX_TOKENS, PI_DEFAULT_RESERVE_TOKENS);
    for (const e of CATALOG) {
      assert.equal(e.maxTokens, PUBLISHED_MAX_TOKENS, `${e.id} maxTokens`);
      assert.ok(e.maxTokens <= e.contextWindow, `${e.id}: maxTokens above its own window`);
      assert.ok(
        e.contextWindow - PI_DEFAULT_RESERVE_TOKENS + e.maxTokens <= e.contextWindow,
        `${e.id}: prompt at the compaction boundary plus maxTokens exceeds the window`,
      );
    }
  });
});

describe("thinking", () => {
  test("the catalog states there is no thinking control", () => {
    // Measured 2026-10-08: five spellings (reasoning_effort, reasoning.effort,
    // enable_thinking, thinking.budget_tokens, chat_template_kwargs) all returned
    // HTTP 200 and changed nothing.
    assert.equal(NO_THINKING_CONTROL, true);
    for (const e of CATALOG) {
      assert.equal(
        "thinking" in e,
        false,
        `${e.id}: no catalog entry may carry a thinking shape — the gateway has none`,
      );
    }
  });
});

describe("listing parity", () => {
  test("every id the recorded listing exposes has a catalog entry", () => {
    // The 2026-11-03 hole: the gateway listed 13 ids while the catalog knew 10,
    // and the three it did not know were simply unreachable from pi — no error,
    // no warning, they just were not in /model. The fixture is the snapshot, the
    // catalog is what ships: when they drift, the user loses models silently.
    const listed = new Set(listing.data.map((row) => row.id));
    const missing = [...listed].filter((id) => !CATALOG_BY_ID.has(id));
    assert.deepEqual(missing, [], "a listed id with no catalog entry cannot be selected");
  });
});

describe("pricing", () => {
  test("exactly the five lab models are 限时免费, and free means all three rates are zero", () => {
    assert.deepEqual([...LIMITED_TIME_FREE_IDS].sort(), [
      "Agents-A1",
      "Atria-Dawn",
      "Atria-Dawn-Preview",
      "Sage-A1.5",
      "intern-s2",
    ]);
    for (const e of CATALOG) {
      const zero = e.ink.hit === 0 && e.ink.miss === 0 && e.ink.out === 0;
      assert.equal(e.limitedTimeFree, zero, `${e.id}: free flag disagrees with its rates`);
    }
  });

  test("inkCost is zero for a free model whatever the token counts", () => {
    assert.equal(inkCost("intern-s2", { input: 1_000_000, output: 1_000_000 }), 0);
  });

  test("inkCost follows the documented formula, including the cache split", () => {
    // quick-start/04-model-limits-and-pricing.md: cost = hit/1e6*P_hit +
    // miss/1e6*P_miss + out/1e6*P_out. glm-5.3 is 2 / 8 / 28.
    const cost = inkCost("glm-5.3", { input: 600_000, output: 200_000, cacheRead: 100_000 });
    assert.ok(cost !== null);
    // 0.1*2 + 0.5*8 + 0.2*28 = 0.2 + 4 + 5.6
    assert.equal(Number(cost!.toFixed(6)), 9.8);
  });

  test("input with no reported cache tokens bills entirely as a miss", () => {
    // The docs: an upstream that cannot tell hit from miss bills everything as
    // miss — and the chat route was measured reporting cached_tokens: 0 for two
    // identical prompts in a row.
    assert.equal(
      Number(inkCost("qwen3.8-27b", { input: 1_000_000, output: 0 })!.toFixed(6)),
      0.8,
    );
    assert.equal(
      Number(inkCost("qwen3.8-27b", { input: 1_000_000, output: 0, cacheRead: 0 })!.toFixed(6)),
      0.8,
    );
  });

  test("cacheRead can never exceed the input it is part of", () => {
    const cost = inkCost("glm-5.3", { input: 100, output: 0, cacheRead: 10_000 });
    assert.equal(Number(cost!.toFixed(9)), 0.0002); // 100 tokens, all at the hit rate
  });

  test("an id outside the catalog has no price (never invent one)", () => {
    assert.equal(inkCost("some-future-model", { input: 1000, output: 1000 }), null);
    assert.equal(inkCost("", { input: 1, output: 1 }), null);
  });
});

describe("modalities", () => {
  test("image input is claimed for exactly the six models the evidence supports", () => {
    const withImage = CATALOG.filter((e) => e.input.includes("image")).map((e) => e.id);
    assert.deepEqual(withImage.sort(), [
      "deepseek-v4-flash-vision",
      "deepseek-v4.1-flash-1017",
      "intern-s2",
      "kimi-k2.6",
      "qwen3.8-27b",
      "Agents-A1",
      "Sage-A1.5",
    ].sort());
  });

  test("deepseek-v4-pro-0813 stays text-only even though its docs row claims image", () => {
    // Pinned deliberately: the platform's model table says 文本、图像 for this id,
    // the live listing says text only, and the model itself settled it on
    // 2026-10-08 — the image part was accepted with HTTP 200 and silently
    // dropped, and the reasoning said "model does not accept multimodal input".
    const entry = CATALOG_BY_ID.get("deepseek-v4-pro-0813")!;
    assert.deepEqual(entry.input, ["text"]);
    assert.match(entry.note ?? "", /contradiction/i);
  });

  test("every input entry is a modality pi understands", () => {
    for (const e of CATALOG) {
      for (const modality of e.input) assert.ok(modality === "text" || modality === "image");
      assert.ok(e.input.includes("text"), `${e.id}: a chat model must accept text`);
    }
  });
});

describe("windows", () => {
  test("Atria-Dawn-Preview publishes the measured-accepted window, not either document's", () => {
    const atria = CATALOG_BY_ID.get("Atria-Dawn-Preview")!;
    assert.equal(atria.contextWindow, 196_608);
    assert.ok(atria.contextWindow < 262_144, "docs claim 256K; 262144 was measured rejected");
    assert.ok(atria.contextWindow < 524_288, "listing claims 512K; unreachable");
  });

  test("the other nine windows match both the listing and the docs", () => {
    const expected: Record<string, number> = {
      "intern-s2": 262_144,
      "Agents-A1": 262_144,
      "kimi-k2.6": 262_144,
      "qwen3.8-27b": 262_144,
      "deepseek-v4-flash-0731": 1_048_576,
      "deepseek-v4-flash-vision": 1_048_576,
      "deepseek-v4-pro-0813": 1_048_576,
      "glm-5.3": 1_048_576,
      "minimax-m3": 1_048_576,
    };
    for (const [id, window] of Object.entries(expected)) {
      assert.equal(CATALOG_BY_ID.get(id)!.contextWindow, window, id);
    }
  });
});

describe("surfaces", () => {
  test("Responses is documented for eleven models and absent for exactly two", () => {
    const without = CATALOG.filter((e) => !e.surfaces.responses).map((e) => e.id);
    assert.deepEqual(without.sort(), ["intern-s2", "qwen3.8-27b"]);
  });

  test("all thirteen are documented for both the OpenAI chat and the Anthropic surface", () => {
    for (const e of CATALOG) {
      assert.equal(e.surfaces.chatCompletions, true, e.id);
      assert.equal(e.surfaces.anthropicMessages, true, e.id);
    }
  });
});
