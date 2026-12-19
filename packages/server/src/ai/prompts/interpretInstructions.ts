import {
  Companion,
  type InterpretBlock,
  type InterpretedBlock,
  type InterpretedStep,
  type InterpretInstructionsRequest,
} from "@recipe-book/shared";
import { type } from "arktype";
import type { ReadonlyDeep } from "type-fest";
import type { AiRunner } from "../aiRunner.ts";
import { isSkippable } from "../skippable.ts";
import { mentionsEquipment } from "./mentionsEquipment.ts";
import { parseDurationSeconds } from "./parseDuration.ts";

/** One block per prompt: given several, small models skip some of them. */
export const BLOCKS_PER_PROMPT = 1;
/** The answer repeats the text, plus a little for each step. */
const maxTokensFor = (text: string) => 400 + text.length;

/** As in the organize prompt: numbers rather than ids, and a flat shape. */
const InterpretModelOutput = Companion(
  "InterpretModelOutput",
  type({
    blocks: type({
      block: "number.integer",
      steps: type({
        action: "string",
        text: "string",
        "ingredients?": "number.integer[]",
        "equipment?": "number.integer",
      }).array(),
    }).array(),
  }),
);
type InterpretModelOutput = typeof InterpretModelOutput.type.infer;

/** What every prompt that asks for steps says about them. */
export const STEP_RULES = `- "action": one verb, such as Mix, Bake, Chop or Simmer.
- "text": the part of the block this step is, copied exactly. The steps of a block, in order, cover its text.
- "ingredients": numbers from the ingredient list that the step acts on.
- "equipment": a number from the equipment list, only when the step uses it.`;
export const STEP_ADVICE = `Make a separate step for each action, including those joined by "and" or "then".
Any sentence telling the cook to do something is a step, however short. Only a block with nothing to do (a description, who it serves) has an empty list of steps. Never invent anything the text does not say.`;

const SYSTEM = `You read the method of a recipe and turn each numbered block of text into cooking steps.

For each step give:
${STEP_RULES}

${STEP_ADVICE}

Examples, with ingredients 1 "flour", 2 "egg" and equipment 1 "Oven":
Block "Preheat the oven to 200 C." -> {"blocks":[{"block":1,"steps":[{"action":"Preheat","text":"Preheat the oven to 200 C.","equipment":1}]}]}
Block "Beat the eggs into the flour. Bake until golden." -> {"blocks":[{"block":1,"steps":[{"action":"Beat","text":"Beat the eggs into the flour.","ingredients":[2,1]},{"action":"Bake","text":"Bake until golden.","equipment":1}]}]}
Block "Drain and serve." -> {"blocks":[{"block":1,"steps":[{"action":"Drain","text":"Drain and serve."}]}]}
Block "A family favourite." -> {"blocks":[{"block":1,"steps":[]}]}`;

/** Names as the model is shown them: it answers with the numbers. */
export const numbered = (entries: readonly { name: string }[]) =>
  entries.map((e, i) => `${i + 1} "${e.name}"`).join(", ") || "none";

/** The model's numbered step, as one about the request's own ingredients and equipment. */
export function toStep(
  request: ReadonlyDeep<InterpretInstructionsRequest>,
  step: ReadonlyDeep<InterpretModelOutput["blocks"][number]["steps"][number]>,
): InterpretedStep | undefined {
  const instruction = step.action.trim();
  if (instruction === "") return undefined;
  const picked = step.equipment === undefined ? undefined : request.equipment[step.equipment - 1];
  const equipment = picked && mentionsEquipment(step.text, picked.name) ? picked : undefined;
  const seconds = parseDurationSeconds(step.text);
  return {
    instruction,
    description: step.text,
    ingredient_ids: (step.ingredients ?? []).flatMap((n) => request.ingredients[n - 1]?.id ?? []),
    ...(equipment !== undefined && { equipment_id: equipment.id }),
    ...(seconds !== undefined && { duration_seconds: seconds }),
  };
}

/** The model's answers as steps, keeping only those about blocks it was actually given. */
function toBlocks(
  request: ReadonlyDeep<InterpretInstructionsRequest>,
  batch: ReadonlyDeep<InterpretBlock[]>,
  output: InterpretModelOutput,
): InterpretedBlock[] {
  const found = new Map<string, InterpretedBlock>();
  for (const answer of output.blocks) {
    const block = batch[answer.block - 1];
    if (block === undefined || found.has(block.id)) continue;
    const steps = answer.steps.flatMap((step) => toStep(request, step) ?? []);
    if (steps.length > 0) found.set(block.id, { id: block.id, steps });
  }
  return [...found.values()];
}

/** Turns blocks of a recipe's text into steps, a block to a prompt. */
export async function interpretInstructions(
  runner: AiRunner,
  request: ReadonlyDeep<InterpretInstructionsRequest>,
  signal?: AbortSignal,
): Promise<{ blocks: InterpretedBlock[]; skipped: string[] }> {
  const context = `Ingredients: ${numbered(request.ingredients)}\nEquipment: ${numbered(request.equipment)}`;
  const blocks: InterpretedBlock[] = [];
  const skipped: string[] = [];
  for (let start = 0; start < request.blocks.length; start += BLOCKS_PER_PROMPT) {
    const batch = request.blocks.slice(start, start + BLOCKS_PER_PROMPT);
    const text = batch.map((b, i) => `Block ${i + 1}: ${JSON.stringify(b.text)}`).join("\n");
    try {
      const output = await runner.generateObject({
        system: SYSTEM,
        prompt: `${context}\n${text}`,
        schema: InterpretModelOutput,
        maxTokens: maxTokensFor(text),
        ...(signal && { signal }),
      });
      blocks.push(...toBlocks(request, batch, output));
    } catch (error) {
      // A block the model cannot finish only loses itself; anything else would repeat
      if (!isSkippable(error)) throw error;
      console.warn("Skipped a block of recipe text:", error.message);
      skipped.push(...batch.map((b) => b.id));
    }
  }
  return { blocks, skipped };
}
