/**
 * Whether giving `id` the parent `newParent` would make a loop: `newParent` is `id` itself, or has
 * it as an ancestor. `parentOf` describes the tree as it will otherwise be; a loop that is already
 * there (and does not pass through `id`) does not count.
 */
export function wouldCreateParentLoop<Id>(
  parentOf: (id: Id) => Id | undefined,
  id: Id,
  newParent: Id,
): boolean {
  const seen = new Set<Id>();
  for (let at: Id | undefined = newParent; at !== undefined && !seen.has(at); at = parentOf(at)) {
    if (at === id) return true;
    seen.add(at);
  }
  return false;
}
