/**
 * README ↔ catalog consistency.
 *
 * The model table in the README is the part of the docs a user actually reads, and
 * it is the part that rots first: a model is added to `catalog.ts`, or a window is
 * corrected after a probe, and the table keeps yesterday's numbers. Nothing else
 * fails when that happens, so the table is checked against the catalog here rather
 * than maintained by hand.
 *
 * Only the *data* columns are compared. The prose (notes, provenance markers, the
 * surfaces columns) stays human-written.
 */

import assert from "node:assert/strict";
import test, { describe } from "node:test";
import { readFileSync } from "node:fs";
import { CATALOG } from "../catalog.ts";
import { PUBLISHED_MAX_TOKENS } from "../catalog.ts";

const README = readFileSync(new URL("../README.md", import.meta.url), "utf8");

interface Row {
  id: string;
  name: string;
  window: number;
  maxTokens: number;
  input: string[];
  ink: [number, number, number];
  free: boolean;
  responses: boolean;
  anthropic: boolean;
}

/** Digits with or without the thin space the table uses as a thousands separator. */
const num = (text: string): number => Number(text.replace(/[^\d.]/g, ""));

function parseTable(): Row[] {
  // Scope the parse to the model table: the README has other tables whose first
  // column is also a backticked path (`| \`POST /v1/chat/completions\` | …`), and
  // picking those up made this test assert against the wrong rows.
  const lines = README.split("\n");
  const start = lines.findIndex((line) => line.startsWith("| id | name | window |"));
  assert.ok(start >= 0, "the model table header was not found in the README");
  const rows: string[] = [];
  for (const line of lines.slice(start + 1)) {
    if (!line.startsWith("|")) break;
    if (/^\|[\s:-]+\|/.test(line)) continue; // the ---|--- separator
    rows.push(line);
  }
  return rows.map((line) => {
    const cells = line.split("|").slice(1, -1).map((cell) => cell.trim());
    const [idCell, name, window, maxTokens, input, ink, responses, anthropic] = cells;
    assert.ok(idCell && window && maxTokens && input && ink, `unparsable README row: ${line}`);
    // Cells may carry a footnote marker († ‡) or emphasis; the data underneath
    // is what has to match the catalog.
    const plain = (text: string) => text.replace(/[†‡*]/g, "").trim();
    return {
      id: idCell.replace(/`/g, ""),
      name: plain(name),
      window: num(window),
      maxTokens: num(maxTokens),
      input: plain(input)
        .split(",")
        .map((part) => part.trim())
        .filter(Boolean),
      ink: ink
        .replace(/\*\*/g, "")
        .replace(/限时免费/g, "")
        .split("/")
        .map((part) => num(part)) as [number, number, number],
      free: /限时免费/.test(ink),
      responses: responses === "✔",
      anthropic: anthropic === "✔",
    };
  });
}

describe("the README model table matches the catalog", () => {
  const rows = parseTable();

  test("has exactly one row per catalog entry, same ids", () => {
    assert.equal(rows.length, CATALOG.length, "row count");
    assert.deepEqual(
      rows.map((row) => row.id).sort(),
      [...CATALOG.map((entry) => entry.id)].sort(),
    );
  });

  test("every row's numbers are the catalog's numbers", () => {
    for (const entry of CATALOG) {
      const row = rows.find((candidate) => candidate.id === entry.id)!;
      assert.equal(row.window, entry.contextWindow, `${entry.id} window`);
      assert.equal(row.maxTokens, entry.maxTokens, `${entry.id} maxTokens`);
      assert.equal(row.maxTokens, PUBLISHED_MAX_TOKENS, `${entry.id} maxTokens vs PUBLISHED_MAX_TOKENS`);
      assert.equal(row.name, entry.name, `${entry.id} name`);
      assert.deepEqual(row.input, entry.input, `${entry.id} input`);
      assert.deepEqual(row.ink, [entry.ink.hit, entry.ink.miss, entry.ink.out], `${entry.id} 墨点 rates`);
      assert.equal(row.free, entry.limitedTimeFree, `${entry.id} free flag`);
      assert.equal(row.responses, entry.surfaces.responses, `${entry.id} Responses column`);
      assert.equal(row.anthropic, entry.surfaces.anthropicMessages, `${entry.id} Anthropic column`);
    }
  });

  test("the free-model count in the prose is not a hardcoded number that can drift", () => {
    // "three of them 0 墨点" is prose, so it is checked against the catalog rather
    // than left to rot. The words are the point: a number would need this test to
    // change too, which is exactly what makes it honest.
    const free = CATALOG.filter((entry) => entry.limitedTimeFree).length;
    assert.equal(free, 3, "if this changed, the README sentence must change with it");
    assert.match(README, /three of them 0 墨点/);
  });

  test("the provider id, base URL and env vars in the README are the real ones", () => {
    assert.match(README, /provider id\s+tokenplan-intern-ai/);
    assert.match(README, /https:\/\/discovery-api\.intern-ai\.org\.cn\/v1/);
    assert.match(README, /TOKENPLAN_INTERN_AI_API_KEY/);
    assert.match(README, /TOKENPLAN_API_KEY/);
  });

  test("the README does not claim a pi version other than the ones it was verified against", () => {
    // Per the house convention: a support claim names the tool and the version it
    // was verified with. If the host moves, this sentence has to be re-earned —
    // 1.4.0 offline (typecheck, suite, runtime load), 1.1.0 for the gateway runs.
    assert.match(README, /built against pi 1\.1\.0 \/ pi-ai 1\.1\.0/);
    assert.match(README, /re-verified on pi 1\.4\.0 \/ pi-ai 1\.4\.0/);
    assert.match(README, /No claim is made about any other pi\s+version/);
  });
});
