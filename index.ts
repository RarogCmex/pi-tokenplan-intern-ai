/**
 * 书生·端砚 TokenPlan (Intern InkStone) provider for pi.
 *
 * Registers `tokenplan-intern-ai`: ten chat models behind Shanghai AI
 * Laboratory's Token Plan gateway, priced in 墨点 (ink dots) rather than any fiat
 * currency, with no thinking control of any kind, a live `/v1/models` overlay that
 * reads the gateway's OpenRouter-style listing, two wire surfaces pinned per model
 * (Responses where the gateway serves it, Chat Completions where it does not), and
 * an error layer that separates the two conditions this gateway reports as
 * HTTP 429.
 *
 * Built and measured on pi 1.1.0 / pi-ai 1.1.0 (2026-10-08); re-verified offline
 * on pi 1.4.0 / pi-ai 1.4.0 (2026-10-22) — see README § What is verified.
 *
 * pi boundaries (1.1.0, unchanged in 1.4.0): `message_end` rewrites the error
 * bubble, and `turn_end` appends a persistent `custom_message` in the TUI only.
 * There is deliberately **no** `before_provider_request` hook — see the comment
 * where it would be.
 */

// NOTE on this import: pi's extension loader aliases the bare
// "@earendil-works/pi-ai" specifier to pi-ai's compat entrypoint, a strict
// superset of the core one that re-exports `openAICompletionsApi`. Subpaths
// other than /compat, /oauth and /providers/all are NOT aliased. tsconfig.json
// mirrors the loader's alias so `npm run typecheck` sees what pi sees, and
// test/no-network.ts mirrors it for `node --test`. This is the only
// pi-runtime-only import in the package; everything else lives in modules plain
// Node can load, which is what makes them testable offline.
import { openAICompletionsApi, openAIResponsesApi } from "@earendil-works/pi-ai";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { clarifyErrorMessage, isAuthError, isQuotaExhausted, shouldClarify } from "./errors.ts";
import { PROVIDER_ID, resolveBaseUrl } from "./models.ts";
import { buildTokenPlanProvider } from "./provider.ts";

/**
 * Which persistent help entry an errored message earned, decided **once** at
 * `message_end` from the raw gateway body and remembered by object identity.
 *
 * Why not re-derive it at `turn_end`: pi applies the `message_end` replacement in
 * place on the stored message (`_replaceMessageInPlace`,
 * pi-coding-agent/dist/core/agent-session.js:883-896, pi 1.4.0), so `turn_end` sees
 * the *rewrite*. Substring-matching the rewrite is a trap in both directions — the
 * auth rewrite quotes `quota_exceeded` to contrast it, and the throttle rewrite
 * quotes it to warn against it, so a naive `includes("quota_exceeded")` test labelled
 * both of them "empty balance" (caught by `test/entry.test.ts`, which drives the two
 * hooks in pi's real order). Identity survives the in-place replacement, so the
 * decision made on the raw text is still available later. A WeakMap keeps it from
 * pinning messages alive.
 */
const helpKindByMessage = new WeakMap<object, "quota" | "auth">();

/**
 * Text fallback for a `turn_end` that was handed a different object than
 * `message_end` saw (a message restored from the transcript, a host that reorders
 * the hooks, another extension in the chain). It has to recognise **both** shapes —
 * the raw gateway body and our own rewrite — and the order is what makes that safe:
 * the throttle rewrite quotes `quota_exceeded` to warn against retrying it, so it is
 * excluded first, by the clause only it produces.
 */
function helpKindFromText(text: string): "quota" | "auth" | null {
  // Raw gateway body (a turn_end that never saw our message_end):
  if (isQuotaExhausted(text)) return "quota";
  if (isAuthError(text)) return "auth";
  // Our own rewrite, which no longer has the flattened `<status>: <json>` shape the
  // predicates parse. Each branch is recognised by a clause only it produces — and
  // the throttle branch is checked first, because it quotes `quota_exceeded` to warn
  // against retrying it.
  if (/rate limit \(HTTP 429/.test(text)) return null;
  if (/墨点 quota exceeded/.test(text)) return "quota";
  if (text.includes(`/login ${PROVIDER_ID}`)) return "auth";
  return null;
}

export default function (pi: ExtensionAPI) {
  const baseUrl = resolveBaseUrl();

  // One rewrite, applied to this provider's error stops only. The dispatch order
  // inside clarifyErrorMessage is the design: overflow first (compaction is the
  // only recovery that saves the session), then the exhausted-墨点 429 (which has
  // to become non-retryable — measured, pi retries it as-is), then everything
  // that only needs explaining.
  pi.on("message_end", (event) => {
    const message = event.message;
    if (message.role !== "assistant") return;
    if (!shouldClarify(message)) return;
    const raw = message.errorMessage ?? "";
    const modelId = (message as { model?: string }).model;
    const errorMessage = clarifyErrorMessage(raw, modelId, baseUrl);
    if (!errorMessage) return;

    // Remember which persistent entry this error earned, classified from the RAW
    // body via the same predicates the rewrite used — not by re-matching the
    // rewrite, which quotes other cases' codes on purpose (see helpKindByMessage).
    // Set only after a rewrite actually landed, so a body that merely mentions a
    // code inside an unrelated 5xx cannot conjure a billing hint.
    if (isQuotaExhausted(raw)) helpKindByMessage.set(message as object, "quota");
    else if (isAuthError(raw)) helpKindByMessage.set(message as object, "auth");

    return { message: { ...message, errorMessage } };
  });

  // The two states a user has to act on — an empty 墨点 balance and a rejected
  // key — get a persistent entry in the TUI, because the rewritten error bubble
  // scrolls away and the console link with it. Guarded three ways (error outcome,
  // this provider, and the two cases) and deduped by customType so re-emits do
  // not stack.
  //
  // `ctx.hasUI` is load-bearing: an entry appended *after* the errored assistant
  // message makes `pi -p` print nothing at all, so print mode keeps only the
  // rewritten bubble.
  pi.on("turn_end", (event, ctx) => {
    if (!ctx.hasUI) return;
    if (event.outcome !== "error") return;
    const msg = event.message as unknown as {
      role: string;
      stopReason?: string;
      provider?: string;
      errorMessage?: string;
      model?: string;
    };
    if (!shouldClarify(msg)) return;
    const raw = msg.errorMessage ?? "";
    // Only the two "go do something in the console" cases are worth a permanent
    // entry; a throttle is transient and a routing mistake is already explained in
    // the bubble. The kind was decided at message_end from the raw body; the text
    // fallback covers a message that arrived by another route.
    const kind = helpKindByMessage.get(msg as object) ?? helpKindFromText(raw);
    if (!kind) return;
    const customType = `${PROVIDER_ID}-${kind}-help`;
    if (event.entries.some((e) => (e as { customType?: string }).customType === customType)) return;
    const content =
      kind === "quota"
        ? `TokenPlan (书生·端砚): the 墨点 balance is empty — HTTP 429 \`quota_exceeded\`, which is not a ` +
          "rate limit and does not clear by retrying. There is no balance API a model key can call, so " +
          "the console is the only place to see it: https://discovery.intern-ai.org.cn/token-plan/home " +
          "(个人中心 → 墨点余额 / 用量查询). Grants are monthly during the beta, and the three 限时免费 models " +
          "(intern-s2, Agents-A1, Atria-Dawn-Preview — 0 墨点 as of 2026-10-08) keep working meanwhile."
        : `TokenPlan (书生·端砚): the API key was rejected. Keys are created in the console, shown in full ` +
          "once, expire, and can be revoked there: https://discovery.intern-ai.org.cn/token-plan/home " +
          `(个人中心 → TokenPlan → API Key). Then run \`/login ${PROVIDER_ID}\` or set ` +
          "`TOKENPLAN_INTERN_AI_API_KEY` / `TOKENPLAN_API_KEY`. An empty balance is a different error " +
          "(429 `quota_exceeded`), so this is a credential problem, not a billing one.";
    return {
      entries: [
        ...event.entries,
        {
          type: "custom_message",
          customType,
          content,
          display: true,
        },
      ],
    };
  });

  // No `before_provider_request` hook, and that is a measured result rather than
  // an omission. Every payload shape pi 1.1.0 produces for this provider was
  // probed against the live gateway on 2026-10-08 and accepted:
  //
  //   user turn as a parts array          200 (Sarvam's gateway 400s on this)
  //   tool result with `content: ""`      200 (the shape that killed whole
  //                                          sessions on two other gateways)
  //   tool result with no `name`          200, and a user turn directly after
  //                                          a tool result is fine too
  //   assistant replay carrying
  //     `reasoning_content`               200
  //   image part with no `detail`         200 and the image was *seen* — the
  //                                          docs call `image_url.detail`
  //                                          required, measurement says it is not
  //   `store`, `service_tier`              accepted and ignored (both are now
  //                                          suppressed via compat flags anyway)
  //   reasoning/thinking parameters       accepted and ignored — so there is
  //                                          nothing to strip, and `reasoning:
  //                                          false` in the catalog means pi does
  //                                          not send them at all
  //
  // The one shape the gateway *does* reject is `role: "developer"` (HTTP 422),
  // and that is fixed where it belongs — `compat.supportsDeveloperRole: false` —
  // rather than by rewriting payloads after pi built them.

  // Two adapters, one catalog: seven models are pinned to `/v1/responses` and
  // three to `/v1/chat/completions` (the gateway answers `404 "<id> does not
  // support openai_responses protocol"` for those three — measured 2026-10-09).
  // `TOKENPLAN_INTERN_AI_SURFACE=chat` moves all ten back to Chat Completions
  // without an edit, which is the escape hatch if a Responses quirk shows up.
  pi.registerProvider(
    buildTokenPlanProvider(
      { "openai-completions": openAICompletionsApi(), "openai-responses": openAIResponsesApi() },
      baseUrl,
    ),
  );
}
