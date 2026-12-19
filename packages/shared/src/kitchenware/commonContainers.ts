import { fixedId } from "../types/ids.ts";
import { ContainerId } from "../types/kitchenware.ts";

/**
 * Default selectable containers when building a recipe. Shared by the container editor, the
 * instruction ingredient tree and the session page, so all show the same names, and by the server
 * AI, which picks from the same list. A recipe may use them whether or not the book's own containers
 * have them.
 */
export const COMMON_CONTAINERS = [
  { id: fixedId(ContainerId, "bowl"), name: "Bowl" },
  { id: fixedId(ContainerId, "pot"), name: "Pot" },
  { id: fixedId(ContainerId, "steamer"), name: "Steamer" },
  { id: fixedId(ContainerId, "foil"), name: "Foil" },
  { id: fixedId(ContainerId, "pan"), name: "Pan" },
  { id: fixedId(ContainerId, "plate"), name: "Plate" },
  { id: fixedId(ContainerId, "skillet"), name: "Skillet" },
  { id: fixedId(ContainerId, "stand_mixer"), name: "Stand Mixer" },
  { id: fixedId(ContainerId, "baking_dish"), name: "Baking Dish" },
  { id: fixedId(ContainerId, "casserole"), name: "Casserole Dish" },
  { id: fixedId(ContainerId, "slow_cooker"), name: "Slow Cooker" },
  { id: fixedId(ContainerId, "blender"), name: "Blender" },
] as const;

const COMMON_CONTAINER_IDS: ReadonlySet<string> = new Set(COMMON_CONTAINERS.map((c) => c.id));

/** Whether the app knows the container by itself, so a recipe naming it is never missing anything. */
export function isCommonContainer(id: ContainerId): boolean {
  return COMMON_CONTAINER_IDS.has(id);
}
