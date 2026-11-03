# Changelog

Entries are read by pi 1.5.0 and shown under "Extension Updates" on the first fresh
launch after the package version grows. Headings must stay in the `## [x.y.z]` form —
pi's parser (`dist/utils/changelog.js`) only recognises a version triple.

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
