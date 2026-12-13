import type { Prompter } from "../bootstrap/prompter.ts";

export type ScriptedPrompter = Prompter & {
  /** Everything said, in order. */
  said: string[];
  /** Every question asked, in order, and whether it hid the answer. */
  asked: { question: string; hidden: boolean }[];
  closed: boolean;
};

/** A prompter that gives `answers` in order, and fails a question it has no answer for. */
export function scriptedPrompter(answers: readonly string[]): ScriptedPrompter {
  const queue = [...answers];
  const prompter: ScriptedPrompter = {
    said: [],
    asked: [],
    closed: false,
    say(text) {
      prompter.said.push(text);
    },
    async ask(question, options = {}) {
      prompter.asked.push({ question, hidden: options.hidden === true });
      const answer = queue.shift();
      if (answer === undefined)
        throw new Error(`No answer scripted for ${JSON.stringify(question)}`);
      return answer;
    },
    close() {
      prompter.closed = true;
    },
  };
  return prompter;
}
