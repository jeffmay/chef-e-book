import { type } from "arktype";
import { Companion } from "../../types/companion.ts";

/** The most ingredients one request may ask about. */
export const ORGANIZE_BATCH_SIZE = 25;
/** The most parents offered for one ingredient. */
export const ORGANIZE_CANDIDATE_LIMIT = 12;

// Ids are plain strings on the wire: whoever receives them checks them against what it asked about.
export const OrganizeCandidate = Companion(
  "OrganizeCandidate",
  type({ id: "string", name: "string > 0" }),
);
export type OrganizeCandidate = typeof OrganizeCandidate.type.infer;

export const OrganizeItem = Companion(
  "OrganizeItem",
  type({
    id: "string",
    name: "string > 0",
    "parent_name?": "string",
    candidates: OrganizeCandidate.type.array().atMostLength(ORGANIZE_CANDIDATE_LIMIT),
  }),
);
export type OrganizeItem = typeof OrganizeItem.type.infer;

/** The body of `POST /ai/organize-ingredients`. */
export const OrganizeIngredientsRequest = Companion(
  "OrganizeIngredientsRequest",
  type({
    items: OrganizeItem.type.array().atMostLength(ORGANIZE_BATCH_SIZE),
    /** The job this step belongs to (`POST /ai/jobs`); servers that need a license require it. */
    "job_id?": "string > 0",
  }),
);
export type OrganizeIngredientsRequest = typeof OrganizeIngredientsRequest.type.infer;

/** Put an ingredient under one the person already has. */
const ExistingParent = type({
  item_id: "string",
  decision: "'existing'",
  parent_id: "string",
});

/** Put an ingredient, and others like it, under a parent of this name. */
const NewParent = type({
  item_id: "string",
  decision: "'new_parent'",
  parent_name: "string > 0",
  sibling_ids: "string[]",
});

/** The ingredient is the same thing as another, with only preparation or serving words added. */
const Merge = type({
  item_id: "string",
  decision: "'merge'",
  target_id: "string",
});

export const ParentSuggestion = Companion(
  "ParentSuggestion",
  ExistingParent.or(NewParent).or(Merge),
);
export type ParentSuggestion = typeof ParentSuggestion.type.infer;

/** Only the changes worth making: an ingredient best left alone has no suggestion. */
export const OrganizeIngredientsResponse = Companion(
  "OrganizeIngredientsResponse",
  type({
    suggestions: ParentSuggestion.type.array(),
    /** The ids of the ingredients the model could not answer about in time, or at all. */
    "skipped?": "string[]",
  }),
);
export type OrganizeIngredientsResponse = typeof OrganizeIngredientsResponse.type.infer;
