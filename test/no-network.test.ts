import assert from "node:assert/strict";
import test from "node:test";

// The guard is a property of the suite, not a claim about it: `npm test` runs
// `node --test --import ./test/no-network.ts`, which replaces globalThis.fetch
// with a thrower. If this test ever passes while a real request went out, the
// preload stopped being applied and every other "offline" assertion is worth
// nothing.
test("the no-network preload blocks global fetch", async () => {
  await assert.rejects(
    async () => globalThis.fetch("https://discovery-api.intern-ai.org.cn/v1/models"),
    /network blocked/,
  );
});
