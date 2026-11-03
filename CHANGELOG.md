# Changelog

Entries are read by pi 1.5.0 and shown under "Extension Updates" on the first fresh
launch after the package version grows. Headings must stay in the `## [x.y.z]` form —
pi's parser (`dist/utils/changelog.js`) only recognises a version triple.

## [0.2.0] - 2026-11-03

### Added

- **Three ids the gateway started listing but the catalog did not know**:
  `Atria-Dawn`, `Sage-A1.5` and `deepseek-v4.1-flash-1017`. Measured
  2026-11-03: `GET /v1/models` returns **13** rows (was 10); the three were
  unreachable from pi until now.
  - `Atria-Dawn` — free, text-only (proven by refusal: "I can't view images"),
    `chat` and `responses` both 200.
  - `Sage-A1.5` — free, vision **proven by understanding** (answered "Red" for
    the 8×8 test PNG, `usage.prompt_tokens_details.image_tokens: 64`), forced
    thinker: the whole `max_tokens: 32` went to `reasoning_content`.
  - `deepseek-v4.1-flash-1017` — 1M window, listing says text+image; **not
    billable on this account** (`429 quota_exceeded`), so everything beyond the
    listing is its claim.
- **`Agents-A1` serves Responses after all.** The catalog said `responses: false`
  from a single 2026-10-09 404; on 2026-11-03 the same id answered
  `POST /v1/responses` with 200 (`max_output_tokens` ≥ 16). This gateway also
  returns `404 model_not_available` for an output-cap overshoot, so one call was
  never evidence. Responses is now documented for eleven models, Chat
  Completions for two.

### Changed

- The listing fixture is the **2026-11-03** body (13 rows); every count that
  derives from it moved with it: catalog 10 → 13, 限时免费 3 → 5, image input
  5 → 6 (the added `Sage-A1.5` and `deepseek-v4.1-flash-1017`), Responses 7 → 11.
- README table, prose and the surface-evidence table updated; `§` marks the three
  rows whose windows/prices are the listing's claim rather than a measurement,
  because this account cannot bill the paid one and the other two were never
  pushed to their limit.

### Added (guards)

- **A listing-parity test.** The 2026-11-03 hole was silent: the gateway listed
  13 ids, the catalog knew 10, and the three it did not know simply could not be
  selected — no error, no warning. The test now asserts every id in the recorded
  listing has a catalog entry, so the next drift fails loudly instead of hiding.
- `research/probes/2026-11-03-get-v1-models.json` (raw body) and
  `research/probes/2026-11-03-probe.md` (what the key can and cannot buy) keep
  the measurement rather than the memory of it.

### Verified

`npm test`: **217 pass / 0 fail** (204 committed + 13 assertions that moved with
the counts), `tsc -p tsconfig.json` clean, on pi 1.5.0 / Node v26.10.0.

**Live status of the key** (asked and answered 2026-11-03): it works, and it
buys more than the free tier of the lab's own models — everything from the
external vendors (`deepseek-*`, `glm-5.3`, `kimi-k2.6`, `minimax-m3`,
`qwen3.8-27b`) answers `429 quota_exceeded`, i.e. the account holds no 墨点.
So five models are usable today: `intern-s2`, `Agents-A1`, `Atria-Dawn`,
`Atria-Dawn-Preview`, `Sage-A1.5`.

## [0.1.2] — 2026-11-03

**Re-verified against pi 1.5.0** (2026-11-03): `tsc -p tsconfig.json` clean,
**213/213** tests green, offline boot unchanged. This release carries no
provider-behaviour change: it is the 1.5.0 host migration plus the first
`CHANGELOG.md`, which pi reads by default from the package root
(`pi.changelogPath` is therefore not set).

- **Fixed — the one real break in 1.5.0 for this package.** pi-ai 1.5.0 no longer
  re-exports TypeBox: pi maps an extension's `Type` import to the compat entry
  *plus the TypeBox it bundles*, which is a runtime mapping `tsc` does not see.
  `npm run typecheck` failed with `TS2305: has no exported member 'Type'` in
  `live/check.ts` and `test/wire-format.test.ts`. Both now import `Type` from
  `typebox` directly (the form the 1.5.0 extensions doc prescribes for new code),
  and `scripts/link-pi.mjs` links the host's bundled `typebox` next to pi and
  pi-ai. The test assertions are unchanged.
- **Adopted — the package changelog.** pi 1.5.0 reads `<package>/CHANGELOG.md`
  and shows entries newer than the version it last saw on the first fresh launch;
  a git package only moves when `version` grows, hence the patch bump.
- **Not adopted from 1.5.0, deliberately.** The pi-schema tool-argument
  validation and coercion contract does not reach this package: it registers no
  tools. `keyHint()`/`keyText()` need a custom tool renderer (none);
  `blocked` on `ctx.ui.custom()` needs an inline custom UI (`/login` uses
  `ui.select`/`ui.input`); `pi.exec()` is never called, so `maxBuffer`/
  `truncated` are moot; `Usage.cost.totalFromProvider` and `responseModel` are
  filled by the host runtime, and this package declares `model.cost` for the
  catalog without building an `AssistantMessage`. GPT-6.1 Terra, models.dev v2
  and the changed defaults are host catalogs; this package's cards come from its
  own measured surface × model matrix. MCP OAuth client registration does not
  apply.
- **Docs.** README's verification section gains the 1.5.0 run and the reasons
  each 1.5.0 feature does or does not reach this package.

## [0.1.1] — 2026-10-22

Re-verified offline on pi 1.4.0: typecheck clean against the linked 1.4.0
packages, 213/213 offline tests green, and the extension loaded in a real pi
1.4.0 process with the same ten models. No provider-surface change; the live
harness was not re-run (it spends 墨点).

## [0.1.0] — 2026-10-09

Initial release, after a 2026-10-08 recon round (key validated, docs mirrored,
surfaces measured): the TokenPlan (书生·端砚) provider — ten chat models with
墨点 pricing, discovery plus the live `/v1/models` overlay, `/v1/responses` for
the seven models that serve it with chat-completions fallback for the other
three, an error layer that separates the gateway's two 429s (cluster rate limit
vs exhausted 墨点), `/login`, an 182-test offline suite, and a bounded live
harness with a 墨点 ledger. The pi-bigmodel review follow-up landed in the same
cycle: a shared rewrite marker, a fallback that recognises our own text, the
turn_end help kind decided at `message_end`, and the env-var table.
