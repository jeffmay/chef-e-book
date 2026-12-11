/**
 * Every import step gives this to its `Modal` as `onClose`, which is what Escape and a backdrop
 * click ask: a stray press must not lose the import. Only the step's buttons close it.
 */
export const keepOpen = () => false;
