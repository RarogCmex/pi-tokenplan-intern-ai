/**
 * Loader alias only — no network blocking.
 *
 * `test/no-network.ts` does two things: it mirrors pi's loader alias for the bare
 * "@earendil-works/pi-ai" specifier, and it replaces `globalThis.fetch` with a
 * thrower. A scratch script that has to *capture* pi's payload with the real
 * adapter and then *send* those bytes to the live gateway needs the first and must
 * not have the second. This file is that first half, and it lives in `research/`
 * (never in `test/`) so it cannot weaken the offline suite by accident.
 */
import { registerHooks } from "node:module";

registerHooks({
  resolve(specifier, context, next) {
    if (specifier === "@earendil-works/pi-ai") {
      return next("@earendil-works/pi-ai/compat", context);
    }
    return next(specifier, context);
  },
});
