import { ingredientNameKey } from "../../names/nameKey.ts";
import { ORGANIZE_CANDIDATE_LIMIT, type OrganizeCandidate } from "./organizeWire.ts";

type Words = { readonly all: ReadonlySet<string>; readonly head: string; readonly key: string };

function wordsOf(name: string): Words {
  // "Parsley, for garnish" says the word "parsley"
  const key = ingredientNameKey(name.replace(/[^\p{L}\p{M}\p{N}'’-]+/gu, " "));
  const words = key.split(" ");
  return { all: new Set(words), head: words.at(-1) ?? "", key };
}

const within = (inner: ReadonlySet<string>, outer: ReadonlySet<string>) =>
  [...inner].every((word) => outer.has(word));

/**
 * Whether `parentName` could name a broader kind of `childName`: every word of it is in the
 * child's name. The siblings {@link parentCandidates} also offers fail this, so a model that picks
 * one as the parent ("White Sugar" for "Brown Sugar") is not believed.
 */
export function isBroaderName(parentName: string, childName: string): boolean {
  return within(wordsOf(parentName).all, wordsOf(childName).all);
}

/**
 * The entries of `pool` that could plausibly be a parent or a sibling of `target`, judged on their
 * words alone, so a model is only ever shown a short list:
 *
 * 1. names made of some of the target's words ("cheese" for "shredded cheddar cheese"), the most
 *    specific first; then
 * 2. names ending in the same word, which could share a new parent with it.
 *
 * Names that add words to the target's are left out: they are kinds of it, not what it is a kind of.
 */
export function parentCandidates(
  target: Readonly<OrganizeCandidate>,
  pool: readonly Readonly<OrganizeCandidate>[],
  limit: number = ORGANIZE_CANDIDATE_LIMIT,
): OrganizeCandidate[] {
  const wanted = wordsOf(target.name);
  const broader: { entry: Readonly<OrganizeCandidate>; size: number }[] = [];
  const alike: Readonly<OrganizeCandidate>[] = [];
  for (const entry of pool) {
    if (entry.id === target.id) continue;
    const words = wordsOf(entry.name);
    if (words.key === "" || words.key === wanted.key) continue;
    if (within(words.all, wanted.all)) broader.push({ entry, size: words.all.size });
    else if (words.head === wanted.head && !within(wanted.all, words.all)) alike.push(entry);
  }
  const byName = (a: Readonly<OrganizeCandidate>, b: Readonly<OrganizeCandidate>) =>
    a.name.localeCompare(b.name) || a.id.localeCompare(b.id);
  broader.sort((a, b) => b.size - a.size || byName(a.entry, b.entry));
  alike.sort(byName);
  return [...broader.map((b) => b.entry), ...alike]
    .slice(0, limit)
    .map(({ id, name }) => ({ id, name }));
}
