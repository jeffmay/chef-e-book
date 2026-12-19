import { type } from "arktype";
import { Companion } from "../../types/companion.ts";

/** The most blocks of text one request may ask about. */
export const INTERPRET_BLOCK_LIMIT = 50;

// Ids are plain strings on the wire: whoever receives them checks them against what it asked about.
const Named = type({ id: "string", name: "string > 0" });

export const InterpretBlock = Companion(
  "InterpretBlock",
  type({ id: "string", text: "string > 0" }),
);
export type InterpretBlock = typeof InterpretBlock.type.infer;

/** The body of `POST /ai/interpret-instructions`: some of one recipe's text, and what it may refer to. */
export const InterpretInstructionsRequest = Companion(
  "InterpretInstructionsRequest",
  type({
    ingredients: Named.array(),
    equipment: Named.array(),
    blocks: InterpretBlock.type.array().atMostLength(INTERPRET_BLOCK_LIMIT),
    /** Container types to pick from. When given, the containers ingredients go in are inferred too. */
    "containers?": Named.array(),
    /** Infer the containers without reading the text into steps. */
    "containers_only?": "boolean",
    /** The job this step belongs to (`POST /ai/jobs`); servers that need a license require it. */
    "job_id?": "string > 0",
  }),
);
export type InterpretInstructionsRequest = typeof InterpretInstructionsRequest.type.infer;

export const InterpretedStep = Companion(
  "InterpretedStep",
  type({
    /** The action verb, such as "Mix" or "Bake". */
    instruction: "string > 0",
    /** The part of the block's text this step is, copied from it. */
    description: "string",
    ingredient_ids: "string[]",
    "equipment_id?": "string",
    "duration_seconds?": "number.integer >= 0",
  }),
);
export type InterpretedStep = typeof InterpretedStep.type.infer;

export const InterpretedBlock = Companion(
  "InterpretedBlock",
  type({ id: "string", steps: InterpretedStep.type.array().atLeastLength(1) }),
);
export type InterpretedBlock = typeof InterpretedBlock.type.infer;

export const InferredContainer = Companion(
  "InferredContainer",
  type({
    /** One of the request's container types. */
    container_id: "string",
    /** What it holds, such as "dry ingredients"; may be empty. */
    descriptor: "string",
    ingredient_ids: type("string[]").atLeastLength(2),
  }),
);
export type InferredContainer = typeof InferredContainer.type.infer;

/** Only the blocks that are steps: text that is not one is left out. */
export const InterpretInstructionsResponse = Companion(
  "InterpretInstructionsResponse",
  type({
    blocks: InterpretedBlock.type.array(),
    /** The ids of the blocks the model could not answer about in time, or at all. */
    "skipped?": "string[]",
    /** Absent when they were not asked for (or by a server too old to know of them). */
    "containers?": InferredContainer.type.array(),
    /** Set when they were asked for and the model could not answer about them. */
    "containers_skipped?": "boolean",
  }),
);
export type InterpretInstructionsResponse = typeof InterpretInstructionsResponse.type.infer;
