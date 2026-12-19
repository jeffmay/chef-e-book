import {
  Companion,
  type InferredContainer,
  type InterpretedBlock,
  type InterpretInstructionsRequest,
  type InterpretInstructionsResponse,
} from "@recipe-book/shared";
import { type } from "arktype";
import type { ReadonlyDeep } from "type-fest";
import type { AiRunner } from "../aiRunner.ts";
import { isSkippable } from "../skippable.ts";
import {
  interpretInstructions,
  numbered,
  STEP_ADVICE,
  STEP_RULES,
  toStep,
} from "./interpretInstructions.ts";
import { mentionedContainers } from "./mentionsContainer.ts";

const ModelContainer = {
  type: "number.integer",
  name: "string",
  ingredients: "number.integer[]",
} as const;

const ContainersModelOutput = Companion(
  "ContainersModelOutput",
  type({ containers: type(ModelContainer).array() }),
);
type ContainersModelOutput = typeof ContainersModelOutput.type.infer;

/**
 * The model writes fields in alphabetical order, so `containers` comes before `method`: the steps are
 * written knowing the containers they refer to.
 */
const RecipeModelOutput = Companion(
  "RecipeModelOutput",
  type({
    containers: type(ModelContainer).array(),
    method: type({
      block: "number.integer",
      steps: type({
        action: "string",
        text: "string",
        "ingredients?": "number.integer[]",
        "equipment?": "number.integer",
        "containers?": "number.integer[]",
      }).array(),
    }).array(),
  }),
);
type RecipeModelOutput = typeof RecipeModelOutput.type.infer;

/** Room for the containers; every ingredient is in one at most. */
const containerTokens = (request: ReadonlyDeep<InterpretInstructionsRequest>) =>
  400 + request.ingredients.length * 20;

const CONTAINER_RULES = `- "type": a number from the container type list. Use Bowl when the text does not name one.
- "name": what it holds, in two or three words, such as "dry ingredients", "wet ingredients", "marinade" or "sauce".
- "ingredients": numbers from the ingredient list that are put in it, including ones added to it later.

A container is something ingredients are combined in before or while cooking. Only give containers that hold two or more ingredients from the list. Put each ingredient in one container: the first it goes into. Ingredients combined separately ("in another bowl", "combine the flour and salt; stir into the butter") are their own container. Ingredients added to a container later ("beat in the eggs", "stir in the vanilla") belong to that same container, not a new one. Leave out ingredients that are never combined with others, and things only baked on, cooled on or served on.`;

const CONTAINERS_SYSTEM = `You read the ingredients and method of a recipe and list the containers its ingredients are combined in.

For each container give:
${CONTAINER_RULES}

Example, with ingredients 1 "butter", 2 "sugar", 3 "egg", 4 "flour", 5 "salt", 6 "cherries" and type 1 "Bowl":
"Cream the butter and sugar in a large bowl. Beat in the egg. Combine flour and salt; stir into the butter mixture. Top with cherries."
-> {"containers":[{"type":1,"name":"creamed butter","ingredients":[1,2,3]},{"type":1,"name":"dry ingredients","ingredients":[4,5]}]}`;

const RECIPE_SYSTEM = `You read a whole recipe. First list the containers its ingredients are combined in, then turn every numbered block of its method into cooking steps.

For each container give:
${CONTAINER_RULES}

For each step give:
${STEP_RULES}
- "containers": numbers of the containers whose contents the step acts on as a whole, such as "the flour mixture" or "the batter". Leave it out when the step names its ingredients.

Answer about every block, and leave no sentence of it out. ${STEP_ADVICE}

Example, with ingredients 1 "butter", 2 "sugar", 3 "egg", 4 "flour", 5 "salt", container type 1 "Bowl" and equipment 1 "Oven":
Block 1: "Preheat the oven to 200 C. Grease a tin."
Block 2: "Cream the butter and sugar. Beat in the egg. Combine flour and salt; stir into the butter mixture."
-> {"containers":[{"type":1,"name":"creamed butter","ingredients":[1,2,3]},{"type":1,"name":"dry ingredients","ingredients":[4,5]}],"method":[{"block":1,"steps":[{"action":"Preheat","text":"Preheat the oven to 200 C.","equipment":1},{"action":"Grease","text":"Grease a tin."}]},{"block":2,"steps":[{"action":"Cream","text":"Cream the butter and sugar.","ingredients":[1,2]},{"action":"Beat","text":"Beat in the egg.","ingredients":[3]},{"action":"Combine","text":"Combine flour and salt;","ingredients":[4,5]},{"action":"Stir","text":"stir into the butter mixture.","containers":[2,1]}]}]}`;

const FILLER = new Set(["contents", "in", "mixture", "the"]);

/** The model's name for a container, or nothing when it only repeats the type ("pot contents"). */
function toDescriptor(name: string, typeName: string): string {
  const descriptor = name.trim().replace(/\s+/g, " ");
  const said = new Set([...typeName.toLowerCase().split(" "), ...FILLER]);
  return descriptor
    .toLowerCase()
    .split(" ")
    .every((word) => said.has(word))
    ? ""
    : descriptor;
}

/** The model's containers by the number it gave them, with what does not exist left out. */
function toContainers(
  request: ReadonlyDeep<InterpretInstructionsRequest>,
  output: ReadonlyDeep<ContainersModelOutput>,
): (InferredContainer | undefined)[] {
  return output.containers.map((answer) => {
    const containerType = request.containers?.[answer.type - 1];
    const ids = [
      ...new Set(answer.ingredients.flatMap((n) => request.ingredients[n - 1]?.id ?? [])),
    ];
    // One ingredient on its own is not grouped with anything
    if (containerType === undefined || ids.length < 2) return undefined;
    return {
      container_id: containerType.id,
      descriptor: toDescriptor(answer.name, containerType.name),
      ingredient_ids: ids,
    };
  });
}

const isContainer = (c: InferredContainer | undefined): c is InferredContainer => c !== undefined;

/** Gives each step that acts on a whole container ("the flour mixture") all that is in it. */
function withContents(
  request: ReadonlyDeep<InterpretInstructionsRequest>,
  blocks: readonly InterpretedBlock[],
  containers: readonly InferredContainer[],
): InterpretedBlock[] {
  const names = new Map(request.ingredients.map((i) => [i.id, i.name]));
  const contents = containers.map((c) => ({
    descriptor: c.descriptor,
    ingredient_names: c.ingredient_ids.flatMap((id) => names.get(id) ?? []),
  }));
  return blocks.map((block) => ({
    ...block,
    steps: block.steps.map((step) => ({
      ...step,
      ingredient_ids: [
        ...new Set([
          ...step.ingredient_ids,
          ...mentionedContainers(step.description, contents).flatMap(
            (i) => containers[i]?.ingredient_ids ?? [],
          ),
        ]),
      ],
    })),
  }));
}

function toBlocks(
  request: ReadonlyDeep<InterpretInstructionsRequest>,
  output: ReadonlyDeep<RecipeModelOutput>,
  containers: readonly (InferredContainer | undefined)[],
): InterpretedBlock[] {
  return request.blocks.flatMap((block, i) => {
    const answer = output.method.find((b) => b.block === i + 1);
    const steps = (answer?.steps ?? []).flatMap((modelStep) => {
      const step = toStep(request, modelStep);
      if (step === undefined) return [];
      const whole = (modelStep.containers ?? []).flatMap(
        (n) => containers[n - 1]?.ingredient_ids ?? [],
      );
      return [{ ...step, ingredient_ids: [...new Set([...step.ingredient_ids, ...whole])] }];
    });
    return steps.length === 0 ? [] : [{ id: block.id, steps }];
  });
}

/** What `run` answers, or `undefined` when the model could not answer it: see `isSkippable`. */
async function orSkip<T>(what: string, run: () => Promise<T>): Promise<T | undefined> {
  try {
    return await run();
  } catch (error) {
    if (!isSkippable(error)) throw error;
    console.warn(`Skipped ${what}:`, error.message);
    return undefined;
  }
}

/**
 * Reads one recipe's text into steps and, when the request offers container types, the containers its
 * ingredients are combined in. Both come from one prompt with the whole method, which takes about as
 * long as the steps alone and groups better than asking separately (see `docs/server-ai.md`). What
 * that prompt leaves out is asked the slower way: blocks with no steps one by one, and, when it fails
 * altogether, the containers by themselves.
 */
export async function interpretRecipe(
  runner: AiRunner,
  request: ReadonlyDeep<InterpretInstructionsRequest>,
  signal?: AbortSignal,
): Promise<InterpretInstructionsResponse> {
  if (request.containers === undefined) return interpretInstructions(runner, request, signal);

  const context = `Ingredients: ${numbered(request.ingredients)}\nContainer types: ${numbered(request.containers)}`;
  const inferAlone = () =>
    orSkip("a recipe's containers", async () => {
      const output = await runner.generateObject({
        system: CONTAINERS_SYSTEM,
        prompt: `${context}\nMethod:\n${request.blocks.map((b) => b.text).join("\n")}`,
        schema: ContainersModelOutput,
        maxTokens: containerTokens(request),
        ...(signal && { signal }),
      });
      return toContainers(request, output).filter(isContainer);
    });

  if (request.containers_only === true) {
    const containers = await inferAlone();
    return containers === undefined
      ? { blocks: [], containers: [], containers_skipped: true }
      : { blocks: [], containers };
  }

  const text = request.blocks.map((b, i) => `Block ${i + 1}: ${JSON.stringify(b.text)}`).join("\n");
  const whole = await orSkip("reading a recipe in one go", async () => {
    const output = await runner.generateObject({
      system: RECIPE_SYSTEM,
      prompt: `${context}\nEquipment: ${numbered(request.equipment)}\n${text}`,
      schema: RecipeModelOutput,
      maxTokens: 400 + text.length + containerTokens(request),
      ...(signal && { signal }),
    });
    const containers = toContainers(request, output);
    return {
      containers: containers.filter(isContainer),
      blocks: toBlocks(request, output, containers),
    };
  });

  const containers = whole === undefined ? await inferAlone() : whole.containers;
  const answered = new Map((whole?.blocks ?? []).map((b) => [b.id, b]));
  const rest = await interpretInstructions(
    runner,
    { ...request, blocks: request.blocks.filter((b) => !answered.has(b.id)) },
    signal,
  );
  for (const block of rest.blocks) answered.set(block.id, block);
  // In the order they were asked about
  const blocks = request.blocks.flatMap((b) => answered.get(b.id) ?? []);
  return {
    blocks: withContents(request, blocks, containers ?? []),
    skipped: rest.skipped,
    containers: containers ?? [],
    ...(containers === undefined && { containers_skipped: true }),
  };
}
