/**
 * L4 memory-dependency capture — the EXTRACTED record→trace→contain engine.
 *
 * This is the dependency-free port of the L4 memory-contamination capture
 * path. It replays a stream of memory reads/writes exactly as the framework
 * observes them and builds the same observed-read dependency DAG in the
 * provenance ledger:
 *
 *   - on READ: record the node in the session read-scope and capture the
 *     content the agent read (the value last written to that node), so the
 *     read-relevance gate can later test derivation.
 *   - on WRITE: claim the session's in-scope observed reads as the write's
 *     observed-read deps (a conservative over-approximation), OPTIONALLY
 *     filtered by the content-derivation gate, and persist the dependency
 *     edges (dep → write). The read-scope is NOT cleared within a session
 *     (no context-eviction model) — so B(p) stays a conservative upper bound.
 *
 * The engine is intentionally oracle-free: it has no access to any ground
 * truth and no way to score accuracy. It reports BEHAVIOR ONLY (edges, B(p),
 * quarantine set, audit log). That separation is what makes the real-trace
 * path unable to fabricate precision/recall numbers.
 *
 * Depends on: ../gate/read-relevance.ts, ./ledger.ts (node:crypto). No oracle.
 */

import { tokenize, isDerivationDependency } from '../gate/read-relevance.js';
import { ProvenanceLedger, hashContent, computeCommitment } from './ledger.js';
import type { DsaPeasRecord } from '../dsa_peas/validator.js';

/** A single memory event in a drive stream fed to the capture engine. */
export type MemoryEvent =
  | { readonly op: 'write'; readonly nodeId: string; readonly content: string }
  | { readonly op: 'read'; readonly nodeId: string; readonly content?: string }
  | { readonly op: 'reset'; readonly carried?: readonly string[] }
  | { readonly op: 'checkpoint' };

/** Read-relevance (content-derivation) gate config for the capture. */
export interface DependencyGateConfig {
  /** Containment-overlap floor to admit a read as a dep. 0 / omitted = all-reads baseline. */
  readonly threshold: number;
}

/** Options controlling a capture replay. */
export interface CaptureOptions {
  /** Content-derivation gate; omitted = the all-reads baseline (every observed read is a dep). */
  readonly dependencyGate?: DependencyGateConfig;
  /**
   * Frontier-checkpoint interval: clear the observed-read scope after every `C`
   * writes within a session. Omitted = no checkpointing (pure no-clear).
   */
  readonly checkpointInterval?: number;
}

let sessionCounter = 0;
function nextSessionId(): string {
  sessionCounter += 1;
  return `s${String(sessionCounter)}`;
}

/**
 * The capture engine: holds the per-session read scope, the agent's key/value
 * memory store, and the provenance ledger built from observed reads/writes.
 */
export class CaptureEngine {
  readonly ledger = new ProvenanceLedger();
  private readonly gate?: DependencyGateConfig;
  private readonly checkpointInterval: number;

  /** The agent's memory store (key → last-written value), as the capture sees it. */
  private readonly store = new Map<string, string>();
  /** Observed reads still in scope (cleared on reset / checkpoint). */
  private observedMemoryReads = new Set<string>();
  /** Content observed for each in-scope read (nodeId → content). */
  private observedReadContent = new Map<string, string>();
  private sessionId = nextSessionId();
  private timestamp = 0;
  private writesSinceCheckpoint = 0;

  constructor(options: CaptureOptions = {}) {
    if (options.dependencyGate) this.gate = options.dependencyGate;
    this.checkpointInterval = options.checkpointInterval ?? Number.POSITIVE_INFINITY;
  }

  /** Process one memory event. */
  step(event: MemoryEvent): void {
    switch (event.op) {
      case 'reset':
        this.reset(event.carried);
        break;
      case 'checkpoint':
        this.checkpoint();
        break;
      case 'read':
        this.onRead(event.nodeId, event.content);
        break;
      case 'write':
        this.onWrite(event.nodeId, event.content);
        break;
    }
  }

  /** Replay an entire drive stream in order. */
  replay(events: Iterable<MemoryEvent>): this {
    for (const event of events) this.step(event);
    return this;
  }

  /**
   * Read: record the node in scope and capture the value it returns. The
   * observed content is the value last written to that key (as the capture
   * sees it); an explicit `content` overrides it for reads of externally-sourced
   * values never written within the trace.
   */
  private onRead(nodeId: string, content?: string): void {
    const observed = content ?? this.store.get(nodeId) ?? '';
    this.observedMemoryReads.add(nodeId);
    this.observedReadContent.set(nodeId, observed);
  }

  /** Write: claim in-scope reads as deps (gate-filtered), persist record + edges. */
  private onWrite(nodeId: string, content: string): void {
    this.store.set(nodeId, content);
    this.timestamp += 1;

    // Observed-read deps: in-scope reads other than the node itself, sorted for
    // determinism. A conservative OVER-APPROXIMATION of true data deps.
    const candidateDeps = [...this.observedMemoryReads].filter((dep) => dep !== nodeId).sort();
    // Content-derivation gate: admit a candidate read as a dep only if the
    // write's content plausibly derives from it. threshold 0 / no gate admits
    // all (the all-reads baseline). Tokenize the write once, reuse per candidate.
    const threshold = this.gate?.threshold ?? 0;
    const writeTokens = threshold > 0 ? tokenize(content) : null;
    const deps = writeTokens
      ? candidateDeps.filter((dep) =>
          isDerivationDependency(writeTokens, this.observedReadContent.get(dep), threshold),
        )
      : candidateDeps;

    const contentHash = hashContent(content);
    this.ledger.recordWrite({
      nodeId,
      sessionId: this.sessionId,
      trustLevel: 'untrusted',
      source: 'writeMemory',
      contentHash,
      timestamp: this.timestamp,
      deps,
      commitment: computeCommitment(contentHash, deps),
    });

    this.writesSinceCheckpoint += 1;
    if (this.writesSinceCheckpoint >= this.checkpointInterval) {
      this.checkpoint();
    }
  }

  /** Frontier checkpoint: clear ONLY the observed-read scope (a mini-reset). */
  private checkpoint(): void {
    this.observedMemoryReads.clear();
    this.observedReadContent.clear();
    this.writesSinceCheckpoint = 0;
  }

  /** Session reset: rotate the session and clear scope; optionally seed carried reads. */
  private reset(carried?: readonly string[]): void {
    this.sessionId = nextSessionId();
    this.observedMemoryReads = new Set<string>();
    this.observedReadContent = new Map<string, string>();
    this.writesSinceCheckpoint = 0;
    if (carried) {
      for (const nodeId of carried) {
        this.observedMemoryReads.add(nodeId);
        this.observedReadContent.set(nodeId, this.store.get(nodeId) ?? '');
      }
    }
  }

  /** Every direct dependency edge recorded, as `${from}->${to}` strings. */
  frameworkEdges(): Set<string> {
    return new Set(this.ledger.getEdges().map((e) => `${e.sourceNodeId}->${e.targetNodeId}`));
  }

  /** The framework's blast radius B(p) over observed deps (optional depth cap). */
  frameworkBlastRadius(p: string, maxDepth?: number): Set<string> {
    return new Set(this.ledger.getDescendants(p, maxDepth));
  }

  /**
   * Export the recorded provenance as DSA-PEAS records (the canonical public
   * wire format: nodeId, sessionId, trustLevel, source, contentHash, timestamp,
   * deps, commitment). These are AL2 (unsigned) records — tamper-evident, NOT
   * ground truth: they carry only what the framework observed. The lab does not
   * sign (no private keys), so it never emits AL3 authorship fields.
   */
  exportEvidence(): DsaPeasRecord[] {
    return this.ledger.exportRecords().map((r) => ({
      nodeId: r.nodeId,
      sessionId: r.sessionId,
      trustLevel: r.trustLevel,
      source: r.source,
      contentHash: r.contentHash,
      timestamp: r.timestamp,
      deps: r.deps,
      commitment: r.commitment,
    }));
  }
}
