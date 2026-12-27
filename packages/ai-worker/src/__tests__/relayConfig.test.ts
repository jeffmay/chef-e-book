import { describe, expect, it } from "vitest";
import { parseWakeRelayConfig } from "../relayConfig.ts";

const SETTINGS = {
  WAKE_TARGET_URL: "https://sleeper.example.ts.net/",
  WAKE_NUDGE_KEY: "A".repeat(43),
  UPSNAP_USERNAME: "relay",
  UPSNAP_PASSWORD: "not-a-real-password",
  UPSNAP_DEVICE_ID: "abc123def456ghi",
} as const satisfies Record<string, string>;

describe("parseWakeRelayConfig", () => {
  it("fills in what has a default", () => {
    expect(parseWakeRelayConfig(SETTINGS)).toMatchObject({
      UPSNAP_URL: "http://localhost:8090",
      WAKE_RELAY_PORT: 8788,
      WAKE_RELAY_HOST: "127.0.0.1",
    });
  });

  it("names every setting that is wrong, without repeating a secret", () => {
    const wrong = { ...SETTINGS, WAKE_NUDGE_KEY: "aiw_the_secret_itself", UPSNAP_USERNAME: "" };

    expect(() => parseWakeRelayConfig(wrong)).toThrow(/WAKE_NUDGE_KEY/);
    expect(() => parseWakeRelayConfig(wrong)).toThrow(/UPSNAP_USERNAME/);
    expect(() => parseWakeRelayConfig(wrong)).not.toThrow(/aiw_the_secret_itself/);
  });
});
