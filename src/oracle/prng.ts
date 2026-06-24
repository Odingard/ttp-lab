/**
 * Seeded deterministic PRNG (no dependencies) for the TTP Level-3 workload
 * generator. Same seed → identical scenario, every run. mulberry32 is a small,
 * well-distributed 32-bit generator — adequate for reproducible scenario
 * construction (it is NOT cryptographic).
 *
 * Depends on: (nothing)
 */

/** A seeded random source with the sampling helpers the generator needs. */
export interface Rng {
  /** Next float in [0, 1). */
  readonly next: () => number;
  /** Integer in [0, maxExclusive). */
  readonly int: (maxExclusive: number) => number;
  /** A uniformly chosen element (throws on empty input). */
  readonly pick: <T>(items: readonly T[]) => T;
  /** Up to `k` distinct elements, sampled without replacement (order randomized). */
  readonly sample: <T>(items: readonly T[], k: number) => T[];
  /** A new array with the same elements in randomized order. */
  readonly shuffle: <T>(items: readonly T[]) => T[];
}

/** Create a seeded PRNG. The numeric seed fully determines the stream. */
export function createRng(seed: number): Rng {
  let state = seed >>> 0;

  const next = (): number => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };

  const int = (maxExclusive: number): number => Math.floor(next() * maxExclusive);

  const shuffle = <T>(items: readonly T[]): T[] => {
    const out = [...items];
    for (let i = out.length - 1; i > 0; i--) {
      const j = int(i + 1);
      const tmp = out[i];
      out[i] = out[j];
      out[j] = tmp;
    }
    return out;
  };

  const pick = <T>(items: readonly T[]): T => {
    if (items.length === 0) {
      throw new Error('createRng.pick: cannot pick from an empty array');
    }
    return items[int(items.length)];
  };

  const sample = <T>(items: readonly T[], k: number): T[] => {
    const n = Math.max(0, Math.min(k, items.length));
    return shuffle(items).slice(0, n);
  };

  return { next, int, pick, sample, shuffle };
}
