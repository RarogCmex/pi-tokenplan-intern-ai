/**
 * Secret hygiene.
 *
 * The rule is a test rather than a habit because every one of these is easy to
 * paste in by accident and none of them breaks anything: a key inside an example
 * command, a private absolute path inside a doc, an account identifier inside a
 * recorded `owned_by`. This repo family has leaked a real key into a README and
 * into history twice, so the scan runs on every `npm test`.
 *
 * Two disciplines, both learned the hard way:
 *
 *  - **Every detector is fired at a positive control first.** A scan that fails
 *    open is worse than no scan: a perl/grep invocation that silently skipped
 *    UTF-8 once reported "clean" over a tree that was not. Each rule below
 *    asserts it matches a synthetic bad string before asserting the tree is clean.
 *    The controls are assembled from fragments so that the control itself is not
 *    a hit — a literal example of a leaked path or address in this file would
 *    fail the very scan it demonstrates. (Assembling a *fake* control is not the
 *    same as splitting a real secret to hide it from a substring scan, which
 *    would be worth nothing.)
 *  - **Shape, not value.** Checking for *the* key would mean writing the key into
 *    the test. Checking for the shape `sk-` + 64 hex catches that key, the next
 *    one, and any other user's.
 *
 * `secret.env` is out of scope by design — it is the real key's home and is
 * gitignored (asserted below).
 */

import assert from "node:assert/strict";
import test, { describe } from "node:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const SKIP_DIRS = new Set(["node_modules", ".git"]);
const SCANNED_EXTENSIONS = /\.(ts|mjs|js|json|md)$/;

function sourceFiles(dir = ROOT): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const stats = statSync(full);
    if (stats.isDirectory()) {
      if (SKIP_DIRS.has(entry)) continue;
      out.push(...sourceFiles(full));
      continue;
    }
    if (entry === "secret.env" || entry.endsWith(".env")) continue;
    if (SCANNED_EXTENSIONS.test(entry)) out.push(full);
  }
  return out;
}

const files = sourceFiles();
const texts = new Map(files.map((file) => [file, readFileSync(file, "utf8")]));

/** Every match of `re` across the tree, as `path: snippet`. Global flag added if
 *  missing, because `matchAll` throws without it — a scan that throws is a scan
 *  that reports nothing. */
function scan(re: RegExp): string[] {
  const global = re.flags.includes("g") ? re : new RegExp(re.source, `${re.flags}g`);
  const hits: string[] = [];
  for (const [file, text] of texts) {
    for (const match of text.matchAll(global)) {
      hits.push(`${relative(ROOT, file)}: ${match[0].slice(0, 80)}`);
    }
  }
  return hits;
}

// --- the rules -----------------------------------------------------------------

const KEY_SHAPED = /sk-[0-9a-f]{64}/i;
const PRIVATE_PATH = /(?:\/Users\/|\/home\/|C:\\Users\\)[A-Za-z0-9._-]+/g;
const UUID_SHAPED = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
const EMAIL_SHAPED = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const BEARER_KEY = /Bearer\s+sk-[A-Za-z0-9]{16,}/g;

/** The platform's published support address, and this repo's own LICENSE line. */
const ALLOWED_EMAILS = new Set(["tokenplan@pjlab.org.cn", "denis7774@gmail.com"]);

// --- positive controls, assembled so they are not themselves hits ---------------

const HEX32 = "0123456789abcdef".repeat(4);
const CONTROL = {
  key: `export KEY=sk-${HEX32}`,
  path: `${["/Users", "someone", "pi-plugins"].join("/")}/x.ts`,
  uuid: ["123e4567", "e89b", "12d3", "a456", "426614174000"].join("-"),
  email: ["someone", "example.com"].join("@"),
  bearer: `Authorization: Bearer sk-${"ab12".repeat(6)}`,
};

describe("detectors fire on a positive control", () => {
  test("each pattern matches the thing it exists to catch", () => {
    assert.ok(KEY_SHAPED.test(CONTROL.key), "key shape");
    assert.ok(PRIVATE_PATH.test(CONTROL.path), "private path");
    assert.ok(UUID_SHAPED.test(CONTROL.uuid), "uuid");
    assert.ok(EMAIL_SHAPED.test(CONTROL.email), "email");
    assert.ok(BEARER_KEY.test(CONTROL.bearer), "bearer token");
  });

  test("the UUID rule distinguishes a standalone value from a prefixed identifier", () => {
    // A standalone UUID is the leak shape (fuelix's gateway put the *account* id
    // in `owned_by`). A UUID inside a longer identifier — `req_<uuid>`,
    // `chatcmpl-<uuid>` — is a request/response id from a recorded body, which is
    // evidence, not a secret.
    const standalone = (text: string) => {
      const out: string[] = [];
      for (const match of text.matchAll(new RegExp(UUID_SHAPED.source, "gi"))) {
        const before = text.slice(Math.max(0, match.index! - 1), match.index);
        if (before !== "-" && before !== "_") out.push(match[0]);
      }
      return out;
    };
    assert.deepEqual(standalone(`"owned_by": "${CONTROL.uuid}"`), [CONTROL.uuid]);
    assert.deepEqual(standalone(`"request_id": "req_${CONTROL.uuid}"`), []);
    assert.deepEqual(standalone(`"id": "chatcmpl-${CONTROL.uuid}"`), []);
  });

  test("the scan really walked the tree (a silent no-op would pass every rule below)", () => {
    assert.ok(files.length >= 25, `only scanned ${files.length} files`);
    for (const expected of [
      "README.md",
      "catalog.ts",
      "errors.ts",
      "index.ts",
      "test/fixtures.ts",
      "test/fixtures/models-listing.json",
    ]) {
      assert.ok(files.some((file) => file.endsWith(expected)), `${expected} was not scanned`);
    }
  });
});

describe("no secrets in the tree", () => {
  test("no key-shaped string anywhere", () => {
    // The probe harness sends a deliberately fake bad key, spelled with words so
    // it cannot match this shape. A 64-hex placeholder tripped an earlier
    // revision of this rule — which is the false positive that teaches you to
    // write the rule as a shape and the placeholder as an obvious word.
    assert.deepEqual(scan(KEY_SHAPED), []);
    assert.deepEqual(scan(BEARER_KEY), []);
  });

  test("no private absolute path", () => {
    assert.deepEqual(scan(PRIVATE_PATH), []);
  });

  test("no standalone UUID (an account identifier would arrive this way)", () => {
    const bare: string[] = [];
    for (const [file, text] of texts) {
      for (const match of text.matchAll(new RegExp(UUID_SHAPED.source, "gi"))) {
        const before = text.slice(Math.max(0, match.index! - 1), match.index);
        if (before !== "-" && before !== "_") {
          bare.push(`${relative(ROOT, file)}: ${match[0]}`);
        }
      }
    }
    assert.deepEqual(bare, []);
  });

  test("no account email beyond the two public ones", () => {
    const unexpected = scan(EMAIL_SHAPED).filter((hit) => !ALLOWED_EMAILS.has(hit.split(": ")[1]!));
    assert.deepEqual(unexpected, []);
  });

  test("the listing fixture's owned_by is the platform literal, not an identifier", () => {
    const listing = JSON.parse(readFileSync(new URL("./fixtures/models-listing.json", import.meta.url), "utf8"));
    const owners = new Set(listing.data.map((m: { owned_by?: unknown }) => m.owned_by));
    assert.deepEqual([...owners], ["tokenplan"]);
  });

  test("secret.env is gitignored, and so is the machine-specific tree", () => {
    const ignore = readFileSync(join(ROOT, ".gitignore"), "utf8");
    assert.match(ignore, /^secret\.env$/m);
    assert.match(ignore, /^node_modules\/?$/m);
  });
});
