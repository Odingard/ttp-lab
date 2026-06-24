/**
 * Summary statistics for a seed sweep (the `summarize`/`percentile` timing
 * utilities). Each study figure is deterministic per seed and
 * reported as a distribution (median + spread) across the seed set.
 *
 * Depends on: (nothing — pure stats).
 */

/** Summary statistics for a set of samples. */
export interface TrialStats {
  /** Number of samples (here, seeds). */
  readonly samples: number;
  readonly min: number;
  readonly p25: number;
  readonly median: number;
  readonly p75: number;
  readonly p95: number;
  readonly max: number;
  readonly mean: number;
  /** Inter-quartile range (p75 − p25): a robust spread measure. */
  readonly iqr: number;
}

/** A percentile (0..100) of a numeric sample, via linear interpolation. */
export function percentile(sortedAsc: readonly number[], p: number): number {
  if (sortedAsc.length === 0) return Number.NaN;
  if (sortedAsc.length === 1) return sortedAsc[0];
  const rank = (p / 100) * (sortedAsc.length - 1);
  const lo = Math.floor(rank);
  const hi = Math.ceil(rank);
  if (lo === hi) return sortedAsc[lo];
  const frac = rank - lo;
  return sortedAsc[lo] * (1 - frac) + sortedAsc[hi] * frac;
}

/** Summarize raw samples into a {@link TrialStats}. */
export function summarize(samples: readonly number[]): TrialStats {
  const sorted = [...samples].sort((a, b) => a - b);
  const sum = sorted.reduce((a, b) => a + b, 0);
  const p25 = percentile(sorted, 25);
  const p75 = percentile(sorted, 75);
  return {
    samples: sorted.length,
    min: sorted[0] ?? Number.NaN,
    p25,
    median: percentile(sorted, 50),
    p75,
    p95: percentile(sorted, 95),
    max: sorted[sorted.length - 1] ?? Number.NaN,
    mean: sorted.length > 0 ? sum / sorted.length : Number.NaN,
    iqr: p75 - p25,
  };
}
