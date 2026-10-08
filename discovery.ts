/**
 * Live model discovery — the dynamic half of a semi-dynamic catalog.
 *
 * `GET /v1/models` is **authenticated** on this gateway: without a key it answers
 * `401 {"error":{"code":"invalid_api_key"}}` (measured 2026-10-08), so the
 * refresh must carry the credential. The docs state the call does not deduct
 * 墨点 (`api-reference/02-list-models.md`: 调用该接口不扣减墨点额度), which is what
 * makes an overlay cheap enough to be worth having.
 *
 * The body is not OpenAI's usual `{id, object}` shape — it is an OpenRouter-style
 * catalog (`schema_version: "2.4"`) with `input_modalities`,
 * `output_modalities[].supported_parameters` and `capacity`, which means an
 * unknown id arrives with its own context window and modalities attached. This
 * module reads them, so a model the platform adds during the beta shows up in
 * pi's picker with a usable window instead of a guess.
 *
 * The overlay is **additive** and **unknowns-only**: known ids keep their curated
 * values, because the listing was measured to be *wrong* for one of them
 * (`Atria-Dawn-Preview` advertises 524288 and rejects 262144 — see catalog.ts).
 * A failed, unauthenticated or empty listing leaves the curated baseline (and any
 * previously persisted overlay) untouched.
 */

import type { RefreshModelsContext } from "@earendil-works/pi-ai";
import { CATALOG_BY_ID } from "./catalog.ts";
import { API_KEY_ENV_VARS, guessContext, unknownModelToModel, type TokenPlanModel } from "./models.ts";

interface Modality {
  type?: unknown;
  supported_inputs?: { max_context_length?: { value?: unknown } };
}

interface ListingEntry {
  id?: unknown;
  name?: unknown;
  is_ready?: unknown;
  input_modalities?: unknown;
  output_modalities?: unknown;
}

interface ModelsResponse {
  object?: unknown;
  data?: unknown;
  total_count?: unknown;
}

/** What the listing tells us about one id. `contextWindow` is null when the
 *  listing carries no usable number, which is a real possibility: the field
 *  lives inside a modality entry, not on the model. */
export interface ListedModel {
  id: string;
  name?: string;
  contextWindow: number | null;
  image: boolean;
  ready: boolean;
}

/** Upper bound for a listing-claimed window. Nothing published comes close; the
 *  point is that a corrupt or absurd value must not become pi's compaction
 *  boundary. */
export const MAX_PLAUSIBLE_WINDOW = 4_000_000;

function finitePositive(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return null;
  return Math.floor(value);
}

/**
 * Parse a `/v1/models` body. Pure, so the whole thing is testable offline
 * against the recorded snapshot in `research/probes/`.
 *
 * Two gateway data quirks are handled here, both measured 2026-10-08:
 *
 *  - `deepseek-v4-flash-0731` lists `input_modalities` as `["text","文本"]` — the
 *    same modality twice, the second spelled in Chinese. Only an exact `"image"`
 *    type counts as image support, so a non-English or unknown type can never be
 *    read as an extra capability; it is simply not image.
 *  - `is_ready: false` is a known-bad signal from the platform itself, so such an
 *    id is dropped from the overlay (fail closed on the known, fail open on the
 *    unknown). Every id in the current listing is `is_ready: true`.
 */
export function parseListing(payload: unknown): ListedModel[] {
  if (typeof payload !== "object" || payload === null) return [];
  const data = (payload as ModelsResponse).data;
  if (!Array.isArray(data)) return [];

  const out: ListedModel[] = [];
  const seen = new Set<string>();
  for (const raw of data) {
    if (typeof raw !== "object" || raw === null) continue;
    const entry = raw as ListingEntry;
    if (typeof entry.id !== "string" || !entry.id.trim()) continue;
    const id = entry.id.trim();
    if (seen.has(id)) continue;
    seen.add(id);

    const inputModalities = Array.isArray(entry.input_modalities)
      ? (entry.input_modalities.filter((m): m is Modality => typeof m === "object" && m !== null) as Modality[])
      : [];
    const outputModalities = Array.isArray(entry.output_modalities)
      ? (entry.output_modalities.filter((m): m is Modality => typeof m === "object" && m !== null) as Modality[])
      : [];

    const image = inputModalities.some((m) => m.type === "image");

    // Window: prefer the text input modality's `max_context_length` (what the
    // gateway's own `max_tokens` check was measured to agree with on 9 of 10
    // models), then fall back to the text output modality's `max_length`.
    let contextWindow: number | null = null;
    for (const m of inputModalities) {
      const value = finitePositive(m.supported_inputs?.max_context_length?.value);
      if (value !== null) {
        contextWindow = value;
        break;
      }
    }
    if (contextWindow === null) {
      for (const m of outputModalities) {
        const value = finitePositive((m as { max_length?: { value?: unknown } }).max_length?.value);
        if (value !== null) {
          contextWindow = value;
          break;
        }
      }
    }
    if (contextWindow !== null && contextWindow > MAX_PLAUSIBLE_WINDOW) contextWindow = null;

    out.push({
      id,
      name: typeof entry.name === "string" && entry.name.trim() ? entry.name.trim() : undefined,
      contextWindow,
      image,
      ready: entry.is_ready !== false,
    });
  }
  return out;
}

/**
 * Overlay for discovered ids the catalog does not know. Known ids are skipped so
 * a curated value (measured, dated, commented) always wins over a listing claim.
 */
export function buildOverlay(
  listed: readonly ListedModel[],
  baseUrl: string,
  known: ReadonlySet<string> = new Set(CATALOG_BY_ID.keys()),
): TokenPlanModel[] {
  return listed
    .filter((m) => m.ready && !known.has(m.id))
    .map((m) =>
      unknownModelToModel(
        m.id,
        baseUrl,
        m.contextWindow ?? guessContext(m.id),
        m.image ? ["text", "image"] : ["text"],
      ),
    );
}

/** Resolve the effective key: the refresh credential first, then the env vars.
 *  Both paths trimmed — a key pasted with a trailing newline fails the same 401
 *  as a revoked one, which reads like an account problem. */
export function resolveDiscoveryKey(
  context: RefreshModelsContext,
  env: (name: string) => string | undefined = (name) => process.env[name],
): string | undefined {
  const fromCredential =
    context.credential?.type === "api_key" ? context.credential.key?.trim() : undefined;
  if (fromCredential) return fromCredential;
  for (const name of API_KEY_ENV_VARS) {
    const value = env(name)?.trim();
    if (value) return value;
  }
  return undefined;
}

/**
 * `fetchModels` implementation. Never throws: returning `[]` leaves the curated
 * baseline untouched, so an offline start degrades to "static catalog" instead of
 * "broken provider", and a transient gateway state cannot empty the picker.
 */
export async function fetchTokenPlanModels(
  baseUrl: string,
  context: RefreshModelsContext,
  timeoutMs = 10_000,
  fetchImpl: typeof fetch = (...args: Parameters<typeof fetch>) => globalThis.fetch(...args),
): Promise<TokenPlanModel[]> {
  if (!context.allowNetwork || context.signal.aborted) return [];

  const key = resolveDiscoveryKey(context);
  if (!key) return [];

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const onAbort = () => controller.abort();
  context.signal.addEventListener("abort", onAbort, { once: true });

  try {
    const url = `${baseUrl.replace(/\/+$/, "")}/models`;
    const response = await fetchImpl(url, {
      headers: { Authorization: `Bearer ${key}`, Accept: "application/json" },
      signal: controller.signal,
    });
    if (!response.ok) return [];
    return buildOverlay(parseListing(await response.json()), baseUrl);
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
    context.signal.removeEventListener("abort", onAbort);
  }
}
