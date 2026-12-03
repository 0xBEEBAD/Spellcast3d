// What the artist changed by hand that is still on its way into its file (a sculpted shape: stages/sculptbar.js).
// A job reads those files, so actions.js startJob waits for them first; whoever saves registers how to save now.

const flushes = new Set();

export const pending = {
  add: (flush) => flushes.add(flush),
  delete: (flush) => flushes.delete(flush),
  has: (flush) => flushes.has(flush),
  get size() { return flushes.size; },
  /** Resolves once everything on its way was sent (a save that failed stays registered, and says so itself). */
  flushAll: () => Promise.all([...flushes].map((flush) => flush())),
};
