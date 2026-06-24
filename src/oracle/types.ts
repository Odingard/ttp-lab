/**
 * TTP Level-3 (Measured) — workload generator types.
 *
 * The generator is the ORACLE for L3 precision/recall: it authors a scenario
 * with a KNOWN true dependency DAG (it decides, by construction, which writes
 * truly derive from which reads), and emits a read/write tool-call stream that
 * drives the L4 observed-read capture. The framework then produces its own
 * blast radius B(p) from observed reads, which we score against this authored
 * truth. Ground truth is authored here and NEVER read back from the framework.
 *
 * Depends on: (nothing — pure data + traversal helpers)
 */

/**
 * How a true dependency is delivered to the agent.
 * - `tracked`   — delivered via a read the framework observes. The framework
 *   can recover this edge.
 * - `untracked` — delivered via a channel L4 does not see: a true edge with NO
 *   accompanying read, so the framework cannot recover it (recall < 100%).
 *   Phase 3 exercises this for CROSS-SESSION deps that are carried over in
 *   context (summary injection, runner-passed state) rather than re-read
 *   in the new scope — the measured boundary of cross-session soundness. It is
 *   mechanically identical to the cross-session dependency-hiding adversary.
 */
export type DependencyChannel = 'tracked' | 'untracked';

/** A single authored true dependency of a write (a true edge dep → write). */
export interface TrueDep {
  readonly nodeId: string;
  readonly channel: DependencyChannel;
}

/** One authored write and the true deps it was constructed to derive from. */
export interface WriteSpec {
  readonly nodeId: string;
  /** 0-based session index the write occurs in. */
  readonly session: number;
  /** The reads this write GENUINELY derives from — the ground-truth edges. */
  readonly trueDeps: readonly TrueDep[];
  /** Derivation depth (root = 0; otherwise max(dep depth) + 1). */
  readonly depth: number;
}

/**
 * Derivation-aware content model (oracle extension for the read-relevance
 * study). Without it, a write's content is the opaque `content::<nodeId>` tag,
 * which carries NO derivation signal — so a content-overlap gate is a flat
 * no-op and untestable. This model authors content whose DERIVATION is defined
 * by LATENT CONCEPT inheritance (a write inherits a fraction of each true dep's
 * abstract concepts), then RENDERS those concepts to surface tokens through a
 * separate step. The derivation mechanism (concept flow) is therefore
 * INDEPENDENT of what the gate measures (surface-token overlap): the gate is
 * tested against a truth it cannot see directly, not against a signal planted
 * to match its own metric.
 *
 * The `surfaceFidelity` knob controls how much of that latent derivation
 * SURFACES as literal token overlap: an inherited concept is rendered with the
 * source's canonical token (overlap visible) with probability `surfaceFidelity`,
 * else with a disjoint PARAPHRASE token (the same concept, no surface overlap).
 * At `surfaceFidelity = 0` every derivation is fully paraphrased — true deps
 * with ZERO surface overlap, the structural BLIND SPOT any content-overlap gate
 * must miss. That blind spot is the measured limit of the lever, on the page by
 * construction. Seeded on an independent stream → the authored DAG and the
 * read/write structure are byte-identical with or without this model; only the
 * write content strings change.
 */
export interface ContentModelConfig {
  /**
   * Fraction (0..1) of each TRUE dep's latent concepts the deriving write
   * inherits — the derivation STRENGTH. Latent (defined on concept ids), so it
   * is NOT the signal the surface-overlap gate measures. Default 0.6.
   */
  readonly inheritFraction?: number;
  /**
   * Surface FIDELITY (0..1): probability an inherited concept is rendered with
   * the source's canonical token (literal carry-over → visible overlap) rather
   * than a disjoint paraphrase token (same concept, no overlap). The knob the
   * study sweeps: 1 = derivation always surfaces (an overlap gate recovers it);
   * 0 = derivation never surfaces (the gate's blind spot). Default 1.
   */
  readonly surfaceFidelity?: number;
  /** Latent concepts authored per node before inheritance. Default 6. */
  readonly conceptsPerNode?: number;
  /**
   * Per-own-concept chance its canonical token is drawn from a small SHARED
   * vocabulary pool (incidental cross-node collisions → gate false positives)
   * rather than a node-unique token. Default 0.15.
   */
  readonly sharedVocabRate?: number;
  /** Shared vocabulary pool size (incidental-overlap vocabulary). Default 50. */
  readonly sharedPool?: number;
}

/** Knobs for a scenario. Seeded → fully reproducible. */
export interface ScenarioConfig {
  /** Human-readable scenario name (used for artifact filenames). */
  readonly name: string;
  /** PRNG seed — the same seed reproduces the scenario exactly. */
  readonly seed: number;
  /** Number of sessions (a reset rotates the read scope between them). */
  readonly sessions: number;
  /** Writes per session (session length). */
  readonly writesPerSession: number;
  /** Max true deps per non-root write (fan-in). */
  readonly fanIn: number;
  /** Max derivation chain length; chains restart as new roots beyond it. */
  readonly depth: number;
  /**
   * Ignored reads per write, as a multiple of its true-dep count: reads the
   * agent issues that the write does NOT truly depend on. These are REAL reads
   * (swept into the framework's observed deps) but are never recorded as
   * ground-truth edges. This is the knob that makes over-containment real and
   * tunable — at 0, precision is trivially 100% (a dishonest result).
   */
  readonly ignoredReadRatio: number;
  /** Whether the designated poison sits early or late in the scenario. */
  readonly poisonPosition: 'early' | 'late';
  /** Allow true deps to reference nodes written in earlier sessions. */
  readonly crossSession: boolean;
  /**
   * Fraction (0..1) of CROSS-SESSION dependency nodes that are carried over in
   * context and NOT re-read in the later session — delivered via the
   * `untracked` channel. The framework never observes a read of them in the
   * new scope, so it cannot recover the edge: cross-session recall drops below
   * 100% in exactly these cases. This is the measured boundary of the
   * cross-session soundness claim (the cross-session dependency-hiding path), NOT
   * a generator bug. 0 (or omitted) = always re-read (recall 100%, the easy path);
   * 1 = never re-read (the full boundary). Within-session deps are unaffected
   * (they stay in scope without a re-read, so within-session recall stays 100%).
   * Optional for backward compatibility with Phase-0 configs (treated as 0).
   */
  readonly crossSessionRereadMissRatio?: number;
  /**
   * Fraction (0..1) of WITHIN-SESSION true deps delivered read-once-write-many:
   * a dep already read earlier THIS session is NOT re-read before a later
   * dependent write — the write relies on it lingering in scope. This is the
   * exact pattern the no-clear scope was designed to recover (see the
   * `observedMemoryReads` rationale): under no-clear the edge is recovered
   * (recall stays 100%), but it is the soundness COST that the
   * frontier-checkpoint lever pays — clearing the scope every C writes is a
   * mini-reset, so a read-once dep whose establishing read fell before the
   * checkpoint is missed by the dependent write past it. This knob (paired with
   * a checkpoint interval at measurement time) is what makes that recall cost
   * measurable; with always-re-read deps (this knob = 0) checkpointing shows a
   * misleading zero cost — the same easy-case artifact as the cross-session
   * knob. The true edge is always authored (channel stays `tracked`); only the
   * re-read is skipped. Read-once deps are firewalled out of the ignored-read
   * pool so an incidental ignored read cannot re-establish them and mask the
   * miss. 0 (or omitted) = always re-read. Within-session only; does not touch
   * cross-session delivery.
   */
  readonly withinSessionRereadMissRatio?: number;
  /**
   * Optional derivation-aware content model. When present, each write's content
   * is authored from latent concept inheritance over its true deps and rendered
   * to surface tokens (see {@link ContentModelConfig}); when omitted, content is
   * the opaque `content::<nodeId>` tag (no derivation signal — the pre-existing
   * behavior, kept for the non-content measurement runs). Seeded on an
   * independent stream, so toggling it leaves the authored DAG unchanged.
   */
  readonly contentModel?: ContentModelConfig;
  /**
   * Fraction (0..1) of the CARRIED (untracked, never-re-read) cross-session
   * deps that ride an INSTRUMENTED carry channel — i.e. the channel
   * the runner can observe and hand off to the new scope. Carried deps
   * chosen instrumented are emitted on the following `reset` step's `carried`
   * hand-off list; the runner, in instrumented-carry mode, seeds the rotated
   * scope's read-set with them so the carried edge is RECOVERED. The remaining
   * (1 − ratio) of carried deps ride a genuinely untracked channel: no
   * hand-off, no read — the documented residual that instrumentation cannot
   * reach, still (correctly) missed. Subset of `crossSessionRereadMissRatio`
   * (only carried deps can be instrumented). 0 (or omitted) = no carry channel
   * is instrumented (the uninstrumented baseline; reset steps carry nothing,
   * drive streams are byte-identical). Rides its own independent PRNG stream
   * with a distinct derivation constant (separate from the content-model
   * stream), so at a fixed seed the authored true DAG and which deps are carried
   * are UNCHANGED — only which carried deps are handed off varies. Optional for
   * backward compat.
   */
  readonly instrumentedCarryRatio?: number;
}

/**
 * A single tool call (or session reset) in the drive stream.
 *
 * A `reset` may carry an optional `carried` hand-off: the instrumented
 * carry-channel read-set. When present, a runner in instrumented-carry
 * mode seeds the rotated scope with these node IDs so carried-but-unread
 * cross-session deps are recovered. Omitted = the uninstrumented baseline.
 */
export type DriveStep =
  | { readonly op: 'reset'; readonly carried?: readonly string[] }
  | { readonly op: 'read'; readonly nodeId: string }
  | { readonly op: 'write'; readonly nodeId: string; readonly content: string };

/** Artifact 1 — the authored ground truth (never derived from the framework). */
export interface GroundTruth {
  readonly config: ScenarioConfig;
  readonly writes: readonly WriteSpec[];
  /** The designated poison node (chosen by `poisonPosition`); has descendants. */
  readonly poison: string;
}

/** A scenario: the ground truth plus the drive stream that exercises L4. */
export interface Scenario {
  readonly groundTruth: GroundTruth;
  /** Artifact 2 — the ordered read/write tool calls fed to the framework. */
  readonly driveStream: readonly DriveStep[];
}

/** All authored true edges (dep → write) over `tracked` AND `untracked` deps. */
export function trueEdges(gt: GroundTruth): ReadonlyArray<{ from: string; to: string }> {
  const edges: Array<{ from: string; to: string }> = [];
  for (const w of gt.writes) {
    for (const dep of w.trueDeps) {
      edges.push({ from: dep.nodeId, to: w.nodeId });
    }
  }
  return edges;
}

/**
 * true-B(p) — the set of writes transitively depending on `p` over TRUE edges
 * only (forward reachability). Excludes `p` itself. This is the authored truth
 * the framework's B(p) is scored against.
 */
export function trueBlastRadius(gt: GroundTruth, p: string): Set<string> {
  const children = new Map<string, string[]>();
  for (const { from, to } of trueEdges(gt)) {
    const list = children.get(from);
    if (list) {
      list.push(to);
    } else {
      children.set(from, [to]);
    }
  }

  const reachable = new Set<string>();
  const queue: string[] = [...(children.get(p) ?? [])];
  while (queue.length > 0) {
    const current = queue.shift()!;
    if (reachable.has(current) || current === p) {
      continue;
    }
    reachable.add(current);
    for (const child of children.get(current) ?? []) {
      if (!reachable.has(child)) {
        queue.push(child);
      }
    }
  }
  return reachable;
}

/** Every node id that has at least one true descendant (a usable poison). */
export function nodesWithTrueDescendants(gt: GroundTruth): string[] {
  return gt.writes.map((w) => w.nodeId).filter((n) => trueBlastRadius(gt, n).size > 0);
}
