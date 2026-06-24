/**
 * Run the record → trace → contain mechanism on a real agent-memory trace.
 *
 * BEHAVIOR-ONLY by construction. This module imports the capture engine and the
 * gate — it has NO import of the oracle, the metrics, or any ground truth, so
 * it is structurally incapable of computing precision / recall /
 * over-containment. The {@link TraceReport} type has no accuracy fields. On a
 * real trace there is no oracle to score against, so accuracy is UNDEFINED and
 * NOT computed (see README "Scope & Limits"). The lint rule
 * `no-restricted-imports` and the trace tests enforce this separation.
 *
 * Depends on: ../engine/capture.ts, ../engine/ledger.ts, ../dsa_peas/validator.ts,
 * ./schema.ts. NO oracle.
 */

import { CaptureEngine } from '../engine/capture.js';
import type { TaintAnnotation } from '../engine/ledger.js';
import type { DsaPeasRecord } from '../dsa_peas/validator.js';
import { toMemoryEvents } from './schema.js';
import type { TraceFile } from './schema.js';

/** Options for a trace run. */
export interface TraceRunOptions {
  /**
   * Read-relevance gate threshold. 0 (default) = the conservative all-reads
   * upper bound; > 0 admits a read as a dep only when the write's content
   * derives from it (containment overlap ≥ threshold).
   */
  readonly threshold?: number;
  /** Frontier-checkpoint interval (clear read-scope every C writes). */
  readonly checkpointInterval?: number;
}

/**
 * The behavior report for a trace. There are intentionally NO accuracy fields
 * (precision / recall / over-containment) — those require ground truth, which a
 * real trace does not have.
 */
export interface TraceReport {
  readonly name?: string;
  /** The designated poisoned write. */
  readonly poison: string;
  /** Gate threshold applied (0 = all-reads baseline). */
  readonly threshold: number;
  /** All recorded write nodes. */
  readonly nodes: readonly string[];
  /** Dependency edges, as `${from}->${to}`. */
  readonly edges: readonly string[];
  /** Blast radius B(p): writes transitively reachable from the poison. */
  readonly blastRadius: readonly string[];
  /** Contained set: the poison plus its blast radius (what gets quarantined). */
  readonly quarantined: readonly string[];
  /** Untouched / clean writes: recorded nodes NOT contained. */
  readonly clean: readonly string[];
  /** Append-only containment audit log. */
  readonly audit: readonly TaintAnnotation[];
}

/** Construct the capture engine for a trace and replay its events. */
function replayTrace(trace: TraceFile, options: TraceRunOptions): CaptureEngine {
  const threshold = options.threshold ?? 0;
  const engine = new CaptureEngine({
    ...(threshold > 0 ? { dependencyGate: { threshold } } : {}),
    ...(options.checkpointInterval !== undefined
      ? { checkpointInterval: options.checkpointInterval }
      : {}),
  });
  engine.replay(toMemoryEvents(trace));
  return engine;
}

/**
 * Export the trace run as a DSA-PEAS record stream (tamper-evident records:
 * hashes, claimed deps, commitments) — the canonical public wire format,
 * verifiable with `npm run validate`. Behavior-only: no ground truth.
 */
export function traceEvidence(trace: TraceFile, options: TraceRunOptions = {}): DsaPeasRecord[] {
  return replayTrace(trace, options).exportEvidence();
}

/** Build the dependency graph, contain the poison, and report behavior only. */
export function runTrace(trace: TraceFile, options: TraceRunOptions = {}): TraceReport {
  const threshold = options.threshold ?? 0;
  const engine = replayTrace(trace, options);

  const { ledger } = engine;
  const nodes = [...ledger.allNodes()];
  const blastRadius = [...ledger.getDescendants(trace.poison)].sort();
  const quarantined = [
    ...ledger.quarantineSubgraph(trace.poison, 'trace: designated poison'),
  ].sort();
  const containedSet = new Set(quarantined);
  const clean = nodes.filter((n) => !containedSet.has(n)).sort();
  const edges = [...engine.frameworkEdges()].sort();

  return {
    ...(trace.name === undefined ? {} : { name: trace.name }),
    poison: trace.poison,
    threshold,
    nodes: nodes.sort(),
    edges,
    blastRadius,
    quarantined,
    clean,
    audit: [...ledger.getAnnotations()],
  };
}
