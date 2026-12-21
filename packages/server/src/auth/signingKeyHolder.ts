import type { SigningKeyRing } from "./signingKeys.ts";

export type SigningKeyHolder = {
  /** The keys as last loaded. */
  ring(): SigningKeyRing;
  /** Loads the keys again now (rotating and publishing as `load` does); rejects if that fails. */
  refresh(): Promise<void>;
  /**
   * Loads them again if they are older than `refresh_ms`, and never rejects: a failed load keeps
   * the keys in use, is logged, and is not tried again for `retry_ms`. Call it before a request.
   */
  refreshIfStale(): Promise<void>;
};

export type SigningKeyHolderOptions = {
  refresh_ms: number;
  /** How long after a failed load before the next try (default 5 seconds). */
  retry_ms?: number;
  now?: () => number;
  log?: (message: string, cause: unknown) => void;
};

/**
 * Holds the signing keys a process uses and loads them again when they get old, so a process that
 * outlives a rotation (a long-running server, a function instance kept warm) signs with the current
 * key and other instances' new keys are known to it. Concurrent refreshes share one load.
 */
export async function openSigningKeyHolder(
  load: () => Promise<SigningKeyRing>,
  options: SigningKeyHolderOptions,
): Promise<SigningKeyHolder> {
  const now = options.now ?? Date.now;
  const retryMs = options.retry_ms ?? 5000;
  const log = options.log ?? ((message, cause) => console.error(message, cause));
  let current = await load();
  let loadedAt = now();
  let failedAt: number | undefined;
  let inFlight: Promise<void> | undefined;

  function refresh(): Promise<void> {
    inFlight ??= load()
      .then((ring) => {
        current = ring;
        loadedAt = now();
        failedAt = undefined;
      })
      .finally(() => {
        inFlight = undefined;
      });
    return inFlight;
  }

  return {
    ring: () => current,
    refresh,
    async refreshIfStale() {
      const at = now();
      if (at - loadedAt < options.refresh_ms) return;
      if (failedAt !== undefined && at - failedAt < retryMs) return;
      await refresh().catch((cause: unknown) => {
        failedAt = now();
        log("Could not refresh the token signing keys", cause);
      });
    },
  };
}
