import { fixedId } from "../types/ids.ts";
import { EquipmentId } from "../types/kitchenware.ts";

/**
 * Default selectable equipment for an instruction. Shared by the instruction editor and summary,
 * and by the server AI, which picks from the same list.
 */
export const COMMON_EQUIPMENT = [
  { id: fixedId(EquipmentId, "oven"), name: "Oven" },
  { id: fixedId(EquipmentId, "stove"), name: "Stove" },
  { id: fixedId(EquipmentId, "mixer"), name: "Mixer" },
  { id: fixedId(EquipmentId, "blender"), name: "Blender" },
  { id: fixedId(EquipmentId, "knife"), name: "Knife" },
  { id: fixedId(EquipmentId, "skillet"), name: "Skillet" },
] as const;
