import { Companion, NudgeUrl } from "@recipe-book/shared";
import { type } from "arktype";

/** What a wake relay is told by its environment (`docs/ai-worker.md`, "Waking a sleeping worker"). */
export const WakeRelayConfig = Companion(
  "WakeRelayConfig",
  type({
    /** The nudge address of the worker on the machine that sleeps. */
    WAKE_TARGET_URL: NudgeUrl,
    /**
     * SHA-256 of that worker's secret, base64url: enough to check its nudges, and useless for
     * reading its jobs. Never logged.
     */
    WAKE_NUDGE_KEY: "/^[A-Za-z0-9_-]{43}$/",
    /** Where UpSnap is. */
    UPSNAP_URL: type("string.url").default("http://localhost:8090"),
    UPSNAP_USERNAME: "string > 0",
    UPSNAP_PASSWORD: "string > 0",
    /** The sleeping machine's record id in UpSnap. */
    UPSNAP_DEVICE_ID: "/^[a-z0-9]{15}$/",
    /** The port to take nudges on. */
    WAKE_RELAY_PORT: type("string.integer.parse")
      .to("1 <= number.integer <= 65535")
      .default("8788"),
    /** The address that port is open on: this machine only, for Tailscale Funnel to forward to. */
    WAKE_RELAY_HOST: type("string > 0").default("127.0.0.1"),
  }),
);
export type WakeRelayConfig = typeof WakeRelayConfig.type.infer;

/** The settings from `env`, or the problems with them (all of them, one per line). */
export function parseWakeRelayConfig(
  env: Readonly<Record<string, string | undefined>>,
): WakeRelayConfig {
  const parsed = WakeRelayConfig.type(env);
  if (parsed instanceof type.errors) {
    // A summary quotes what was given, and two of these settings are secrets
    const names = [...new Set([...parsed].map((error) => String(error.path[0])))];
    throw new Error(`The wake relay is not set up right. Check:\n${names.join("\n")}`);
  }
  return parsed;
}
