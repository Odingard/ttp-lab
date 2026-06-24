/**
 * Provenance ledger — standalone in-memory provenance store.
 *
 * This is the EXTRACTED, dependency-free port of the provenance ledger's
 * containment surface: it tags every memory write with its content hash,
 * tamper-evident commitment, and observed-read dependency edges, then answers
 * forward reachability — the blast radius B(p) of a poisoned record — and
 * contains it with append-only quarantine annotations that never mutate the
 * original record.
 *
 * The full system's ledger is SQLite-backed for durability; this port keeps
 * the byte-for-byte commitment format and the exact forward-BFS
 * reachability semantics but holds the DAG in memory, so the lab runs with only
 * `npm install` (no native modules). The commitment bytes match the public
 * DSA-PEAS wire format:
 *   commitment = SHA-256( contentHash ‖ "\n" ‖ unique(deps).sort().join("\n") )
 *
 * Depends on: node:crypto only.
 */

import { createHash } from 'node:crypto';

/** The trust level a record's source was classified at. */
export type TrustLevel = 'trusted' | 'untrusted' | 'unknown';

/** Disposition applied to a record by a containment action. */
export type TaintDisposition = 'quarantine';

/** A single provenance record persisted in the ledger. */
export interface ProvenanceRecord {
  readonly nodeId: string;
  readonly sessionId: string;
  readonly trustLevel: TrustLevel;
  readonly source: string;
  readonly contentHash: string;
  readonly timestamp: number;
  /**
   * Observed-read dependencies: nodeIds observed read before this write. A
   * conservative OVER-APPROXIMATION of true data dependencies, so the forward
   * reachable set B(p) is a conservative UPPER BOUND on contamination.
   */
  readonly deps: readonly string[];
  /** Tamper-evident commitment binding content + deps. */
  readonly commitment: string;
}

/** A directed dependency edge (data flowed source → target). */
export interface ProvenanceEdge {
  readonly sourceNodeId: string;
  readonly targetNodeId: string;
  readonly sessionId: string;
  readonly timestamp: number;
}

/** An append-only containment annotation. Never mutates the original record. */
export interface TaintAnnotation {
  readonly nodeId: string;
  /** The poisoned record that triggered this containment. */
  readonly sourcePoisonId: string;
  readonly disposition: TaintDisposition;
  readonly reason: string;
  readonly timestamp: number;
}

/** SHA-256 content hash (hex). */
export function hashContent(content: string): string {
  return createHash('sha256').update(content, 'utf8').digest('hex');
}

/** Canonicalize a dependency set: de-duplicated, lexicographically sorted. */
function canonicalDeps(deps: readonly string[]): string[] {
  return [...new Set(deps)].sort();
}

/**
 * Tamper-evident commitment binding content + deps:
 * `SHA-256(contentHash ‖ "\n" ‖ sorted(deps).join("\n"))`. A record cannot
 * later alter the deps it claimed without invalidating this commitment. This
 * is the canonical DSA-PEAS commitment byte format.
 */
export function computeCommitment(contentHash: string, deps: readonly string[]): string {
  const payload = `${contentHash}\n${canonicalDeps(deps).join('\n')}`;
  return createHash('sha256').update(payload, 'utf8').digest('hex');
}

/** Input shape for {@link ProvenanceLedger.recordWrite}. */
export type ProvenanceWriteInput = Omit<ProvenanceRecord, 'deps' | 'commitment'> & {
  readonly deps?: readonly string[];
  readonly commitment?: string;
};

/** In-memory provenance ledger: dependency DAG + append-only containment. */
export class ProvenanceLedger {
  private readonly records = new Map<string, ProvenanceRecord>();
  /** Adjacency: source → ordered, de-duplicated targets. */
  private readonly children = new Map<string, string[]>();
  /** Edge identity set (`source->target`), mirroring the SQLite PK (source,target). */
  private readonly edgeKeys = new Set<string>();
  private readonly edges: ProvenanceEdge[] = [];
  private readonly annotations: TaintAnnotation[] = [];

  /** Record a memory write, persisting the record and its dependency edges. */
  recordWrite(input: ProvenanceWriteInput): void {
    const deps = canonicalDeps(input.deps ?? []);
    const commitment = input.commitment ?? computeCommitment(input.contentHash, deps);
    this.records.set(input.nodeId, {
      nodeId: input.nodeId,
      sessionId: input.sessionId,
      trustLevel: input.trustLevel,
      source: input.source,
      contentHash: input.contentHash,
      timestamp: input.timestamp,
      deps,
      commitment,
    });
    for (const dep of deps) {
      const key = `${dep}->${input.nodeId}`;
      if (this.edgeKeys.has(key)) continue;
      this.edgeKeys.add(key);
      this.edges.push({
        sourceNodeId: dep,
        targetNodeId: input.nodeId,
        sessionId: input.sessionId,
        timestamp: input.timestamp,
      });
      const list = this.children.get(dep);
      if (list) {
        list.push(input.nodeId);
      } else {
        this.children.set(dep, [input.nodeId]);
      }
    }
  }

  /** All persisted dependency edges. */
  getEdges(): readonly ProvenanceEdge[] {
    return this.edges;
  }

  /** Direct (one-hop) descendants of a node. */
  getDirectDescendants(nodeId: string): readonly string[] {
    return this.children.get(nodeId) ?? [];
  }

  /**
   * Forward reachability — all records transitively reachable from `nodeId`
   * over the dependency DAG. This is B(p): the contamination blast radius of a
   * poisoned record. Because deps are an over-approximation, B(p) is a
   * conservative UPPER BOUND on contamination. Excludes `nodeId` itself.
   *
   * `maxDepth` (optional) caps traversal at that many hops (direct
   * descendants = depth 1); omitted = unbounded full closure. Depth-k B(p) ⊆
   * full B(p) by construction and equals it once `maxDepth` ≥ the diameter.
   */
  getDescendants(nodeId: string, maxDepth?: number): readonly string[] {
    const limit = maxDepth ?? Number.POSITIVE_INFINITY;
    if (limit <= 0) {
      return [];
    }
    const visited = new Set<string>();
    const queue: Array<{ id: string; depth: number }> = this.getDirectDescendants(nodeId).map(
      (id) => ({ id, depth: 1 }),
    );
    while (queue.length > 0) {
      const { id: current, depth } = queue.shift()!;
      if (visited.has(current) || current === nodeId) {
        continue;
      }
      visited.add(current);
      if (depth >= limit) {
        continue;
      }
      for (const child of this.getDirectDescendants(current)) {
        if (!visited.has(child)) {
          queue.push({ id: child, depth: depth + 1 });
        }
      }
    }
    return [...visited];
  }

  /** Recompute a record's commitment from its contentHash + deps and compare. */
  verifyRecord(record: ProvenanceRecord): boolean {
    return record.commitment === computeCommitment(record.contentHash, record.deps);
  }

  /**
   * Contain a poisoned record and its entire forward blast radius B(p).
   * Appends a quarantine annotation for `poisonId` and every descendant.
   * Returns the full contained set (including `poisonId`).
   */
  quarantineSubgraph(poisonId: string, reason: string, timestamp?: number): readonly string[] {
    const ts = timestamp ?? Date.now();
    const contained = [poisonId, ...this.getDescendants(poisonId)];
    for (const nodeId of contained) {
      this.annotations.push({
        nodeId,
        sourcePoisonId: poisonId,
        disposition: 'quarantine',
        reason,
        timestamp: ts,
      });
    }
    return contained;
  }

  /** Whether a node currently carries a quarantine annotation. */
  isQuarantined(nodeId: string): boolean {
    return this.annotations.some((a) => a.nodeId === nodeId);
  }

  /** Every containment annotation, in append order (the audit log). */
  getAnnotations(): readonly TaintAnnotation[] {
    return this.annotations;
  }

  /** Every recorded node id. */
  allNodes(): readonly string[] {
    return [...this.records.keys()];
  }

  /** A single provenance record by node id (undefined if not recorded). */
  getRecord(nodeId: string): ProvenanceRecord | undefined {
    return this.records.get(nodeId);
  }

  /** Every persisted record, in insertion order — the exportable evidence set. */
  exportRecords(): readonly ProvenanceRecord[] {
    return [...this.records.values()];
  }
}
