import { appendFile } from "node:fs/promises";
import type { ContactKind } from "@recipe-book/shared";

/** A message with a verification code, to an email address or phone number. */
export type ContactMessage = { kind: ContactKind; to: string; code: string };

/** Sends verification codes. Only `console` exists for now; email, SMS and webhooks come later. */
export interface ContactDelivery {
  send(message: ContactMessage): Promise<void>;
}

/**
 * Prints each code to the server log, for a server whose admin reads the codes out to people.
 * With `outboxFile`, also appends each message as one JSON line there (end-to-end tests read it).
 */
export function createConsoleDelivery(
  options: { outboxFile?: string | undefined; log?: (line: string) => void } = {},
): ContactDelivery {
  const log = options.log ?? ((line: string) => console.log(line));
  return {
    async send(message) {
      log(`Verification code for ${message.kind} ${message.to}: ${message.code}`);
      if (options.outboxFile !== undefined) {
        await appendFile(options.outboxFile, `${JSON.stringify(message)}\n`, "utf8");
      }
    },
  };
}
