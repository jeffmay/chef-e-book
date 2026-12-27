import { fromBase64Url } from "@recipe-book/shared";
import { listenForNudges } from "./nudgeListener.ts";
import { parseWakeRelayConfig } from "./relayConfig.ts";
import { createUpSnapWake } from "./upsnap.ts";
import { createWakeRelayHandler } from "./wakeRelay.ts";

/** Runs a wake relay from the environment until it is told to stop (SIGINT or SIGTERM). */
let config;
try {
  config = parseWakeRelayConfig(process.env);
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
}

const handler = createWakeRelayHandler({
  key: fromBase64Url(config.WAKE_NUDGE_KEY),
  targetUrl: config.WAKE_TARGET_URL,
  wake: createUpSnapWake({
    url: config.UPSNAP_URL,
    username: config.UPSNAP_USERNAME,
    password: config.UPSNAP_PASSWORD,
    deviceId: config.UPSNAP_DEVICE_ID,
  }),
  log: (message, detail) => console.warn(message, detail ?? ""),
});

let listener;
try {
  listener = await listenForNudges(handler, {
    port: config.WAKE_RELAY_PORT,
    host: config.WAKE_RELAY_HOST,
  });
} catch (error) {
  console.error("Cannot take nudges:", error instanceof Error ? error.message : error);
  process.exit(1);
}
console.log(
  `Wake relay for ${config.WAKE_TARGET_URL}, on ${config.WAKE_RELAY_HOST}:${listener.port}`,
);

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => void listener.close());
}
