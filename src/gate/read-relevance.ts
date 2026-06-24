/**
 * Read-relevance / taint-at-read — the content-derivation gate (pure helpers).
 *
 * The L4 capture path turns every OBSERVED read in scope into an observed-read
 * dependency edge — a conservative over-approximation of true data deps. At
 * realistic read-imprecision that ignored-read web is what makes the containment
 * denial-of-service unbounded: an early poisoned read reaches
 * almost the whole session at one hop, and no containment-side (depth-k) or
 * scope-side (checkpointing) lever bounds it. This gate attacks the ROOT — read
 * precision — by admitting an observed read as a dependency only when the
 * write's content plausibly DERIVES from it: the fraction of the read's content
 * tokens that reappear in the write (containment overlap) is at or above a
 * tunable threshold. It is framework-observable and needs no agent cooperation.
 *
 * Containment overlap |W ∩ R| / |R| (NOT Jaccard) is deliberate: a true-
 * derivation read's tokens are largely absorbed into the deriving write
 * (overlap ≈ derivation fidelity, independent of how much OTHER unrelated
 * material the write also contains), whereas an incidental cross-component read
 * shares only vocabulary collisions (low overlap). Jaccard would penalize a
 * faithful narrow read against a large write and conflate the two.
 *
 * Depends on: (nothing — pure data).
 */

/**
 * Split content into a set of comparison tokens: lowercased, whitespace-
 * delimited, empties dropped. A set (not a bag) so overlap is membership-based
 * and order/duplication-insensitive — the gate asks which of the read's tokens
 * reappear in the write, not how many times.
 */
export function tokenize(content: string): Set<string> {
  const tokens = new Set<string>();
  for (const raw of content.split(/\s+/)) {
    const tok = raw.toLowerCase();
    if (tok.length > 0) {
      tokens.add(tok);
    }
  }
  return tokens;
}

/**
 * Containment overlap: the fraction of the READ's tokens that also appear in
 * the WRITE, in [0, 1]. Returns 0 when the read has no tokens (nothing to
 * derive from → never admitted on content grounds). This is the gate's score:
 * a read is a dependency iff this value is at or above the threshold.
 */
export function containmentOverlap(
  writeTokens: ReadonlySet<string>,
  readTokens: ReadonlySet<string>,
): number {
  if (readTokens.size === 0) {
    return 0;
  }
  let shared = 0;
  for (const tok of readTokens) {
    if (writeTokens.has(tok)) {
      shared++;
    }
  }
  return shared / readTokens.size;
}

/**
 * Decide whether an observed read is a content-derivation dependency of a write.
 *
 * `threshold <= 0` admits unconditionally — the all-reads baseline (B(p) stays a
 * strict conservative upper bound). When `readContent` is undefined (the read's
 * content was never captured) the gate FAILS OPEN (admits): dropping a dep on
 * missing evidence would break the upper-bound soundness property, so the
 * conservative choice is to keep the edge. Otherwise admit iff the containment
 * overlap of the read's tokens in the write is at or above the threshold.
 */
export function isDerivationDependency(
  writeTokens: ReadonlySet<string>,
  readContent: string | undefined,
  threshold: number,
): boolean {
  if (threshold <= 0) {
    return true;
  }
  if (readContent === undefined) {
    return true;
  }
  return containmentOverlap(writeTokens, tokenize(readContent)) >= threshold;
}
