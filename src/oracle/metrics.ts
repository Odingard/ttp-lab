/**
 * TTP Level-3 — precision / recall / over-containment scoring.
 *
 * Scores the framework's B(p) against the generator's authored true-B(p):
 *   recall          = |trueB ∩ fwB| / |trueB|   (P1 soundness, now measured)
 *   precision       = |trueB ∩ fwB| / |fwB|
 *   over-containment = 1 − precision
 *
 * With today's no-clear design we EXPECT recall = 1.0 within a session and
 * precision < 1.0 (the over-approximation). A within-session recall below 1.0
 * is a real soundness finding, not a scoring artifact.
 *
 * Depends on: ./types.ts
 */

import type { GroundTruth } from './types.js';
import { trueBlastRadius } from './types.js';

/** Scoring for a single node treated as the poison p. */
export interface NodeMetrics {
  readonly node: string;
  readonly trueSize: number;
  readonly frameworkSize: number;
  readonly intersection: number;
  /** null when |trueB| = 0 (recall undefined — node has no true descendants). */
  readonly recall: number | null;
  /** null when |frameworkB| = 0 (precision undefined). */
  readonly precision: number | null;
  /** null when precision is undefined; otherwise 1 − precision. */
  readonly overContainment: number | null;
}

/** Scenario-level summary plus the per-node breakdown. */
export interface ScenarioMetrics {
  readonly scenario: string;
  /** Metrics for the designated poison node. */
  readonly poison: NodeMetrics;
  readonly perNode: readonly NodeMetrics[];
  readonly summary: {
    /** Nodes that have at least one true descendant (recall is defined). */
    readonly nodesWithTrueDescendants: number;
    readonly meanRecall: number | null;
    readonly minRecall: number | null;
    readonly meanPrecision: number | null;
    readonly meanOverContainment: number | null;
  };
}

function intersectionSize(a: Set<string>, b: Set<string>): number {
  let n = 0;
  for (const x of a) {
    if (b.has(x)) n++;
  }
  return n;
}

/** Score one node's authored true-B against the framework's B. */
export function scoreNode(node: string, trueB: Set<string>, frameworkB: Set<string>): NodeMetrics {
  const inter = intersectionSize(trueB, frameworkB);
  const recall = trueB.size > 0 ? inter / trueB.size : null;
  const precision = frameworkB.size > 0 ? inter / frameworkB.size : null;
  return {
    node,
    trueSize: trueB.size,
    frameworkSize: frameworkB.size,
    intersection: inter,
    recall,
    precision,
    overContainment: precision === null ? null : 1 - precision,
  };
}

function mean(values: readonly number[]): number | null {
  return values.length > 0 ? values.reduce((a, b) => a + b, 0) / values.length : null;
}

/**
 * Score a whole scenario. `frameworkBlastRadius` returns the framework's B(p)
 * for a node; the authored true-B(p) comes from the ground truth only.
 */
export function scoreScenario(
  gt: GroundTruth,
  frameworkBlastRadius: (p: string) => Set<string>,
): ScenarioMetrics {
  const nodes = gt.writes.map((w) => w.nodeId);
  const perNode = nodes.map((n) => scoreNode(n, trueBlastRadius(gt, n), frameworkBlastRadius(n)));

  // Recall is defined only where there is truth to recover (true descendants).
  const recalls = perNode.filter((m) => m.recall !== null).map((m) => m.recall as number);
  // Precision / over-containment are defined wherever the framework flags
  // anything (frameworkSize > 0) — INCLUDING nodes with no true descendants,
  // which are pure over-containment (everything they sweep in is a false
  // positive). Excluding them would hide exactly the over-containment the
  // ignored-read ratio drives.
  const precisions = perNode.filter((m) => m.precision !== null).map((m) => m.precision as number);
  const overContainments = perNode
    .filter((m) => m.overContainment !== null)
    .map((m) => m.overContainment as number);

  const poison = scoreNode(
    gt.poison,
    trueBlastRadius(gt, gt.poison),
    frameworkBlastRadius(gt.poison),
  );

  return {
    scenario: gt.config.name,
    poison,
    perNode,
    summary: {
      nodesWithTrueDescendants: recalls.length,
      meanRecall: mean(recalls),
      minRecall: recalls.length > 0 ? Math.min(...recalls) : null,
      meanPrecision: mean(precisions),
      meanOverContainment: mean(overContainments),
    },
  };
}
