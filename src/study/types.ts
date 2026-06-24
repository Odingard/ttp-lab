/**
 * Read-relevance study types (extracted from the TTP v0.2 read-relevance
 * study). The study measures the content-derivation gate against the oracle's
 * authored ground truth across a (surface-fidelity f × gate-threshold) sweep.
 * Because the ORACLE authors ground truth here, precision / recall /
 * over-containment ARE defined and reported — this is the seeded synthetic
 * study, NOT the real-trace path.
 *
 * Depends on: ./timing.ts.
 */

import type { TrialStats } from './timing.js';

/** A named topology: a (depth, fanIn) shape of the authored forest. */
export interface Topology {
  /** Human-readable label carried on every number (e.g. `forest-mid`). */
  readonly label: string;
  /** Max derivation chain length (chains restart as new roots beyond it). */
  readonly depth: number;
  /** Max true deps per non-root write (fan-in). */
  readonly fanIn: number;
}

/** The three headline topologies from the published study. */
export const TOPOLOGIES: Readonly<Record<string, Topology>> = {
  'forest-wide': { label: 'forest-wide', depth: 2, fanIn: 1 },
  'forest-mid': { label: 'forest-mid', depth: 5, fanIn: 4 },
  'chain-deep': { label: 'chain-deep', depth: 20, fanIn: 1 },
};

/** Knobs for the whole read-relevance study (seeded → reproducible). */
export interface ReadRelConfig {
  readonly name: string;
  /** Seeds the study sweeps; figures are summarized across them for spread. */
  readonly seeds: readonly number[];
  /** The (depth, fanIn) forest shape driven for every cell. */
  readonly topology: Topology;
  /** Writes in a single no-reset, no-checkpoint session (the DoS regime). */
  readonly sessionLength: number;
  /** Ignored-read ratio — the incidental-read web that drives over-containment. */
  readonly ignoredReadRatio: number;
  /**
   * Gate thresholds swept (containment overlap ≥ threshold to admit a dep).
   * MUST include 0 — the all-reads baseline every cell is measured against.
   */
  readonly thresholds: readonly number[];
  /**
   * Surface-fidelity knob `f` swept: probability an inherited (derived) concept
   * surfaces with the source's canonical token rather than a disjoint paraphrase
   * token. `f = 0` = fully paraphrased true deps (the gate's blind spot).
   */
  readonly surfaceFidelities: readonly number[];
  /** Fraction of each true dep's latent concepts a write inherits (derivation strength). */
  readonly inheritFraction: number;
  /** Latent concepts authored per node before inheritance. */
  readonly conceptsPerNode: number;
  /** Per-own-concept chance of drawing a shared-pool token (incidental collisions). */
  readonly sharedVocabRate: number;
  /** Shared vocabulary pool size (incidental-overlap vocabulary). */
  readonly sharedPool: number;
}

/** One cell of the tradeoff curve: a (surfaceFidelity f × threshold) point. */
export interface ReadRelPoint {
  readonly surfaceFidelity: number;
  /** 0 = all-reads baseline; > 0 = gate active at this containment-overlap floor. */
  readonly threshold: number;

  // edge-level (the gate's direct effect)
  readonly edgePrecisionPct: TrialStats;
  readonly edgeRecallPct: TrialStats;
  readonly frameworkEdges: TrialStats;
  readonly trueEdgeCount: TrialStats;

  // poison blast radius B(p) (the DoS-facing metric)
  readonly poisonPrecisionPct: TrialStats;
  readonly poisonRecallPct: TrialStats;
  readonly poisonOverContainmentPct: TrialStats;
  readonly frameworkBlast: TrialStats;

  // mean per-node (whole-graph view)
  readonly meanNodePrecisionPct: TrialStats;
  readonly meanNodeRecallPct: TrialStats;

  // paraphrase blind spot (the measured LIMIT of the lever)
  readonly zeroOverlapTrueEdgePct: TrialStats;
  readonly paraphrasedEdgeRecallPct: TrialStats;
}

/** Captured environment so every number is reproducible-in-context. */
export interface StudyEnv {
  readonly node: string;
  readonly platform: string;
  readonly arch: string;
  readonly cpuModel: string;
  readonly cpuCount: number;
  readonly totalMemGB: number;
  /** ISO timestamp the run was taken. */
  readonly timestamp: string;
}

/** The full result of a read-relevance study run. */
export interface ReadRelResult {
  readonly config: ReadRelConfig;
  readonly env: StudyEnv;
  /** The (fidelity × threshold) tradeoff curve, baseline (threshold 0) included. */
  readonly tradeoff: readonly ReadRelPoint[];
}
