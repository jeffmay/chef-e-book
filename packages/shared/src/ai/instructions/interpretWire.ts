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

/** Only the blocks that are steps: text that is not one is left out. */
export const InterpretInstructionsResponse = Companion(
  "InterpretInstructionsResponse",
  type({
    blocks: InterpretedBlock.type.array(),
    /** The ids of the blocks the model could not answer about in time, or at all. */
    "skipped?": "string[]",
  }),
);
export type InterpretInstructionsResponse = typeof InterpretInstructionsResponse.type.infer;
