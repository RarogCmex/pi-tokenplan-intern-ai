/**
 * Provider assembly.
 *
 * Split out from `index.ts` so it loads under plain Node (and `node --test`):
 * everything here resolves through pi-ai's core entrypoint. The one symbol that
 * does not — `openAICompletionsApi`, which pi's loader serves from the compat
 * entrypoint — is injected by `index.ts` instead of imported here.
 */

import {
  createProvider,
  envApiKeyAuth,
  type ApiKeyAuth,
  type Provider,
  type ProviderStreams,
} from "@earendil-works/pi-ai";
import { fetchTokenPlanModels } from "./discovery.ts";
import {
  API_KEY_AUTH_NAME,
  API_KEY_ENV_VARS,
  buildModels,
  CONSOLE_URL,
  DEFAULT_BASE_URL,
  PROVIDER_ID,
  PROVIDER_NAME,
  resolveBaseUrl,
  type GatewayApi,
} from "./models.ts";

export { CONSOLE_URL };

/**
 * Validate a key without spending anything.
 *
 * `GET /v1/models` is the platform's own free call — `api-reference/02-list-models.md`
 * states 调用该接口不扣减墨点额度 ("calling this endpoint does not deduct 墨点"),
 * and it was measured 2026-10-08 returning 200 with the key and 401
 * `invalid_api_key` without one. So `/login` can tell "this key is dead" from
 * "this key works and sees N models" at zero cost, and no generation is needed to
 * find out.
 *
 * Returns `null` when the answer is not decisive (network failure, timeout, a
 * shape we do not recognise) — an inconclusive probe must never be reported as a
 * failed one, or a flaky gateway would make a good key look bad.
 */
export interface KeyCheck {
  ok: boolean;
  status: number;
  models?: number;
}

export async function checkKey(
  key: string,
  baseUrl: string,
  timeoutMs = 10_000,
  fetchImpl: typeof fetch = fetch,
): Promise<KeyCheck | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchImpl(`${baseUrl.replace(/\/+$/, "")}/models`, {
      headers: { Authorization: `Bearer ${key}`, Accept: "application/json" },
      signal: controller.signal,
    });
    if (response.status === 401 || response.status === 403) {
      return { ok: false, status: response.status };
    }
    // Any other non-OK status proves nothing about the key (a 500 or a 503
    // `quota_service_unavailable` is the gateway being unwell, not the key being
    // bad), so it is reported as inconclusive rather than as an acceptance.
    if (!response.ok) return null;
    const body = (await response.json()) as { data?: unknown[]; total_count?: unknown };
    const count = Array.isArray(body?.data)
      ? body.data.length
      : typeof body?.total_count === "number"
        ? body.total_count
        : undefined;
    return { ok: true, status: response.status, models: count };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Stored-key-then-env resolution (`/login` → `TOKENPLAN_INTERN_AI_API_KEY` →
 * `TOKENPLAN_API_KEY`), with trimming on both paths and a free validation pass
 * during login.
 *
 * The key shape is only a hint: measured, this platform issues `sk-` followed by
 * 64 lowercase hex, but rejecting on shape would lock users out the moment the
 * format changes, so a mismatch produces a notice and is saved anyway.
 */
export function tokenPlanApiKeyAuth(
  baseUrl: string = resolveBaseUrl(),
  fetchImpl: typeof fetch = (...args: Parameters<typeof fetch>) => globalThis.fetch(...args),
): ApiKeyAuth {
  const base = envApiKeyAuth(API_KEY_AUTH_NAME, [...API_KEY_ENV_VARS]);
  return {
    ...base,

    async login(interaction) {
      interaction.signal.throwIfAborted();
      interaction.notify({
        type: "info",
        message:
          "Create a TokenPlan API key in the console (个人中心 → TokenPlan → API Key). " +
          "The full key is shown once. All keys of an account share one 墨点 balance and one RPM/TPM budget.",
        links: [{ url: CONSOLE_URL, label: "书生·端砚 TokenPlan console" }],
      });
      const entered = await interaction.prompt({
        type: "secret",
        message: API_KEY_AUTH_NAME,
        placeholder: "sk-...",
      });
      interaction.signal.throwIfAborted();
      const key = entered.trim();
      if (!key) throw new Error("No API key entered.");
      if (!/^sk-[0-9a-f]{64}$/i.test(key)) {
        interaction.notify({
          type: "info",
          message:
            "That does not look like a TokenPlan key (expected sk- followed by 64 hex characters). Saving it regardless.",
        });
      }

      // Free, zero-inference validation. Only a *decisive* rejection is
      // reported as an error; an inconclusive probe is a warning, because a
      // gateway hiccup must not turn a working key away.
      const check = await checkKey(key, baseUrl, 10_000, fetchImpl);
      if (check && !check.ok) {
        throw new Error(
          `That key was rejected by ${baseUrl.replace(/^https?:\/\//, "")} (HTTP ${check.status}). ` +
            `Check it in the console: ${CONSOLE_URL}`,
        );
      }
      if (check?.ok) {
        interaction.notify({
          type: "info",
          message:
            check.models === undefined
              ? "Key accepted by the model listing (free call, nothing spent)."
              : `Key accepted — the listing shows ${check.models} model(s) for this key (free call, nothing spent).`,
        });
      } else {
        // `notify` has exactly four event types (auth_url, device_code, info,
        // progress) — there is no "warning", so an inconclusive probe is worded
        // as info and says plainly that the key is unverified.
        interaction.notify({
          type: "info",
          message:
            "Could not reach the model listing to verify the key, so it was saved unverified. " +
            "The first real request will tell you whether it works.",
        });
      }
      return { type: "api_key", key };
    },

    async resolve(input) {
      const resolved = await base.resolve(input);
      const key = resolved?.auth.apiKey?.trim();
      if (!resolved || !key) return undefined;
      return { ...resolved, auth: { ...resolved.auth, apiKey: key } };
    },
  };
}

/**
 * Both wire shapes this provider can serve, keyed by pi's api id.
 *
 * Injected from `index.ts` because the adapter factories are the one
 * pi-runtime-only symbol in the package; everything else here loads under plain
 * Node, which is what keeps the suite offline.
 */
export type TokenPlanApis = {
  "openai-completions": ProviderStreams;
  "openai-responses": ProviderStreams;
};

/**
 * Build the provider.
 *
 * `models` is the curated baseline — always present, never network-dependent, and
 * each entry pinned to exactly one surface by `resolveApi`. `fetchModels` layers
 * live discovery on top: pi merges the overlay per id, persists it through its own
 * ModelsStore and restores it offline, so a model the platform adds during the beta
 * appears without a plugin release, while a failed listing degrades to the
 * baseline.
 *
 * Both adapters are registered because the catalog is mixed: seven models are
 * served on `/v1/responses` (measured 2026-10-09) and three only on
 * `/v1/chat/completions`, which answers `404 "<id> does not support
 * openai_responses protocol"` for them. A single-surface provider would either
 * lose those three or give up Responses for the other seven. Pinning one route per
 * model — rather than letting a stray `api` fall through — is the modelverse
 * pattern, and it is what makes `TOKENPLAN_INTERN_AI_SURFACE=chat` a one-line
 * downgrade path.
 *
 * The Anthropic surface (`/v1/messages`) is live for all ten and is deliberately
 * **not** registered: see README § Surfaces.
 */
export function buildTokenPlanProvider(
  apis: TokenPlanApis,
  baseUrl: string = resolveBaseUrl(),
  fetchImpl?: typeof fetch,
): Provider<GatewayApi> {
  return createProvider<GatewayApi>({
    id: PROVIDER_ID,
    name: PROVIDER_NAME,
    baseUrl,
    auth: { apiKey: tokenPlanApiKeyAuth(baseUrl, fetchImpl) },
    models: buildModels(baseUrl),
    fetchModels: (context) => fetchTokenPlanModels(baseUrl, context),
    api: { "openai-completions": apis["openai-completions"], "openai-responses": apis["openai-responses"] },
  });
}
