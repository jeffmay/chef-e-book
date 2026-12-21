/** Other words that name a piece of equipment as surely as its own name does. */
const ALSO_NAMED: Readonly<Record<string, readonly string[]>> = {
  oven: ["bake", "roast", "broil"],
  stove: ["stovetop", "burner"],
  knife: ["knives"],
  skillet: ["frying pan"],
};

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Whether a step's words call for the equipment: its name, or a word that means it. Small models
 * attach equipment to steps that use none ("Grease" with a skillet), so theirs is only believed
 * when the text agrees. A tool the step only implies is left for the person to add.
 */
export function mentionsEquipment(text: string, name: string): boolean {
  const key = name.trim().toLowerCase();
  if (key === "") return false;
  const words = [key, ...(ALSO_NAMED[key] ?? [])].map(escape).join("|");
  return new RegExp(String.raw`(?<![a-z])(?:${words})s?(?![a-z])`, "i").test(text);
}
