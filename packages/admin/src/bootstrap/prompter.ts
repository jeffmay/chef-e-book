import { createInterface } from "node:readline/promises";
import { type Readable, Writable } from "node:stream";
import { BootstrapError } from "./bootstrapAdmin.ts";

/** How the wizard talks to the person running it. Tests use a scripted one. */
export interface Prompter {
  /** Shows text. */
  say(text: string): void;
  /** Asks a question and waits for one line. `hidden` does not echo what is typed. */
  ask(question: string, options?: { hidden?: boolean }): Promise<string>;
  close(): void;
}

/** Passes writes through to `target`, except while muted (so a password is not echoed). */
function mutableOutput(target: Writable): { stream: Writable; muted: boolean } {
  const output = {
    muted: false,
    stream: new Writable({
      write(chunk: Uint8Array, _encoding, done) {
        if (!output.muted) target.write(chunk);
        done();
      },
    }),
  };
  return output;
}

/** A prompter on a terminal (or on piped input, where nothing is echoed anyway). */
export function terminalPrompter(
  input: Readable = process.stdin,
  output: Writable = process.stdout,
  terminal: boolean = input === process.stdin && process.stdin.isTTY === true,
): Prompter {
  const mutable = mutableOutput(output);
  const lines = createInterface({ input, output: mutable.stream, terminal });
  // Reading through the iterator keeps lines that arrive before their question (piped input)
  const next = lines[Symbol.asyncIterator]();
  return {
    say(text) {
      output.write(`${text}\n`);
    },
    async ask(question, options = {}) {
      output.write(question);
      mutable.muted = options.hidden === true;
      try {
        const line = await next.next();
        if (line.done === true) {
          throw new BootstrapError("The input ended before every question was answered.");
        }
        return line.value.trim();
      } finally {
        if (mutable.muted) output.write("\n");
        mutable.muted = false;
      }
    },
    close() {
      lines.close();
    },
  };
}
