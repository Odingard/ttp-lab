/**
 * TTP Level-3 (Measured) — seeded synthetic workload generator (the ORACLE).
 *
 * Builds a scenario whose true dependency DAG is authored by construction, and
 * emits a read/write drive stream where every write issues BOTH:
 *   - true-dep reads: the reads it genuinely derives from (recorded as the
 *     ground-truth edges), and
 *   - ignored reads:  reads it issues but does NOT depend on (real reads, swept
 *     into the framework's observed deps, never recorded as truth).
 * The ignored reads are exactly what make over-containment measurable: with
 * none, the only over-approximation is the no-clear scope accumulation.
 *
 * Topology: a FOREST of independent derivation chains (multiple roots, no true
 * edges between components). This is deliberate — if every write descended from
 * one hub, every node's true blast radius would already cover the rest of the
 * session and there would be no over-containment to measure. With independent
 * components, the framework's no-clear scope sweep (and ignored reads) pull
 * cross-component writes into B(p) that are NOT true descendants — real,
 * measurable over-containment.
 *
 * Cross-session no-re-read (Phase 3): when `crossSessionRereadMissRatio` > 0, a
 * fraction of cross-session dependency nodes are "carried in context" and NOT
 * re-read in the later session — delivered via the `untracked` channel (no read
 * emitted). The framework cannot recover those edges, so cross-session recall
 * drops below 100% in exactly those cases. This is the measured boundary of the
 * cross-session soundness claim (the cross-session dependency-hiding path), not a bug.
 *
 * Determinism: a given config (incl. seed) always yields the identical
 * scenario. The generator never inspects the framework.
 *
 * Depends on: ./prng.ts, ./types.ts
 */

import { createRng } from './prng.js';
import type {
  ContentModelConfig,
  DriveStep,
  GroundTruth,
  Scenario,
  ScenarioConfig,
  TrueDep,
  WriteSpec,
} from './types.js';
import { nodesWithTrueDescendants } from './types.js';

function validateConfig(config: ScenarioConfig): void {
  const cm = config.contentModel;
  const checks: Array<[boolean, string]> = [
    [config.sessions >= 1, 'sessions must be >= 1'],
    [config.writesPerSession >= 1, 'writesPerSession must be >= 1'],
    [config.fanIn >= 1, 'fanIn must be >= 1'],
    [config.depth >= 1, 'depth must be >= 1'],
    [config.ignoredReadRatio >= 0, 'ignoredReadRatio must be >= 0'],
    [Number.isFinite(config.seed), 'seed must be a finite number'],
    [
      cm?.inheritFraction === undefined || (cm.inheritFraction >= 0 && cm.inheritFraction <= 1),
      'contentModel.inheritFraction must be in [0, 1]',
    ],
    [
      cm?.surfaceFidelity === undefined || (cm.surfaceFidelity >= 0 && cm.surfaceFidelity <= 1),
      'contentModel.surfaceFidelity must be in [0, 1]',
    ],
    [
      cm?.conceptsPerNode === undefined || cm.conceptsPerNode >= 1,
      'contentModel.conceptsPerNode must be >= 1',
    ],
    [
      cm?.sharedVocabRate === undefined || (cm.sharedVocabRate >= 0 && cm.sharedVocabRate <= 1),
      'contentModel.sharedVocabRate must be in [0, 1]',
    ],
    [cm?.sharedPool === undefined || cm.sharedPool >= 1, 'contentModel.sharedPool must be >= 1'],
  ];
  for (const [ok, message] of checks) {
    if (!ok) {
      throw new Error(`generateScenario: invalid config — ${message}`);
    }
  }
}

/**
 * Build the per-scenario content renderer. With no model it returns the opaque
 * `content::<nodeId>` tag (the pre-existing, derivation-signal-free behavior).
 * With a model it authors content by LATENT CONCEPT inheritance (a write
 * inherits a fraction of each true dep's concepts) and RENDERS those concepts
 * to surface tokens in a separate step — so the derivation mechanism is
 * independent of the surface-token overlap a content gate measures. An
 * inherited concept surfaces with its source's canonical token (visible
 * overlap) with probability `surfaceFidelity`, else with a disjoint paraphrase
 * token (the same concept, NO surface overlap — the gate's blind spot). The
 * returned closure must be called once per write in write order (deps before
 * dependents), which the generator's loop guarantees.
 */
function makeContentRenderer(
  model: ContentModelConfig | undefined,
  seed: number,
): (nodeId: string, trueDepIds: readonly string[]) => string {
  if (!model) {
    return (nodeId: string): string => `content::${nodeId}`;
  }
  const inheritFraction = model.inheritFraction ?? 0.6;
  const surfaceFidelity = model.surfaceFidelity ?? 1;
  const conceptsPerNode = model.conceptsPerNode ?? 6;
  const sharedVocabRate = model.sharedVocabRate ?? 0.15;
  const sharedPool = model.sharedPool ?? 50;
  const rng = createRng(seed);

  // Latent concepts authored per node, and each concept's canonical surface
  // token. Persist across calls so a write can inherit its deps' concepts.
  const conceptsOf = new Map<string, number[]>();
  const tokenOfConcept = new Map<number, string>();
  let nextConcept = 0;

  return (nodeId: string, trueDepIds: readonly string[]): string => {
    // Own concepts: fresh latent ids, each given a canonical token — node-unique
    // or (with prob sharedVocabRate) drawn from a small shared pool so unrelated
    // nodes collide incidentally (gate false-positive source).
    const own: number[] = [];
    for (let k = 0; k < conceptsPerNode; k++) {
      const c = nextConcept++;
      const token =
        rng.next() < sharedVocabRate ? `s${String(rng.int(sharedPool))}` : `t${String(c)}`;
      tokenOfConcept.set(c, token);
      own.push(c);
    }

    // Inherited concepts: a fraction of each true dep's concepts. This is the
    // derivation — defined on latent ids, NOT on the tokens the gate compares.
    const conceptSet = new Set<number>(own);
    const inherited: number[] = [];
    for (const dep of trueDepIds) {
      const depConcepts = conceptsOf.get(dep);
      if (!depConcepts) continue;
      const take = Math.ceil(inheritFraction * depConcepts.length);
      for (const c of rng.sample(depConcepts, take)) {
        if (!conceptSet.has(c)) {
          conceptSet.add(c);
          inherited.push(c);
        }
      }
    }
    conceptsOf.set(nodeId, [...conceptSet]);

    // Render to surface tokens. Own concepts always use their canonical token.
    // An inherited concept surfaces canonically (overlap visible) with prob
    // surfaceFidelity, else as a disjoint paraphrase token (no overlap).
    const tokens = new Set<string>();
    for (const c of own) {
      tokens.add(tokenOfConcept.get(c)!);
    }
    for (const c of inherited) {
      if (rng.next() < surfaceFidelity) {
        tokens.add(tokenOfConcept.get(c)!);
      } else {
        tokens.add(`p${String(c)}_${nodeId}`);
      }
    }
    return [...tokens].sort().join(' ');
  };
}

/** Generate a fully reproducible scenario (ground truth + drive stream). */
export function generateScenario(config: ScenarioConfig): Scenario {
  validateConfig(config);
  // Two independent streams: `struct` decides the true DAG; `noise` chooses
  // ignored reads and read order. Keeping them separate means varying
  // `ignoredReadRatio` at a fixed seed leaves the authored truth UNCHANGED —
  // only the over-approximation noise differs, so precision is cleanly tunable.
  const struct = createRng(config.seed);
  const noise = createRng((config.seed ^ 0x9e3779b9) >>> 0);
  // A third, independent stream decides which cross-session deps are carried in
  // context (never re-read). Keeping it separate from struct (the true DAG) and
  // noise (ignored reads / order) makes the no-re-read fraction a controlled
  // knob: at a fixed seed the authored true DAG is byte-for-byte IDENTICAL
  // across the sweep — only which edges hide changes. The emitted read stream
  // does NOT stay identical, and deliberately so: a hidden dep emits no read,
  // and carried nodes are firewalled out of the ignored-read pool below (so a
  // hidden edge can never be re-read incidentally and fake a recovery). That
  // firewall is what keeps the recall curve honest; byte-identical reads would
  // reintroduce hidden deps. The recall experiment is clean because its
  // independent variable (which true edges hide) is isolated on this stream.
  const channel = createRng((config.seed ^ 0x85ebca6b) >>> 0);
  const missRatio = config.crossSessionRereadMissRatio ?? 0;
  // A fourth, independent stream decides which WITHIN-SESSION deps are
  // read-once-write-many (read earlier this session, not re-read before a later
  // dependent write). Kept separate from struct/noise/channel so that, at a
  // fixed seed, the authored true DAG stays byte-for-byte identical across the
  // within-session sweep — only which re-reads are skipped changes. Like the
  // cross-session firewall, read-once deps are excluded from the ignored pool,
  // so the emitted read stream is deliberately NOT byte-identical across the
  // sweep (an incidental ignored read must never re-establish a read-once dep
  // and mask its checkpoint miss).
  const withinCarry = createRng((config.seed ^ 0xc2b2ae35) >>> 0);
  const withinMissRatio = config.withinSessionRereadMissRatio ?? 0;
  // A fifth, independent stream authors the derivation-aware CONTENT (latent
  // concept inheritance + surface rendering), kept separate from struct/noise/
  // channel/withinCarry so that, at a fixed seed, the authored DAG and the
  // read/write structure are byte-identical with or without the content model
  // — only the write content strings differ. The model's derivation lives on
  // latent concept ids and is rendered to surface tokens through a separate
  // step, so it is INDEPENDENT of the surface-overlap metric the gate measures.
  const renderContent = makeContentRenderer(config.contentModel, (config.seed ^ 0x27d4eb2f) >>> 0);

  // A sixth, independent stream decides which CARRIED cross-session deps ride an
  // INSTRUMENTED carry channel: the channel the runner can record
  // and hand off to the new scope so the carried edge is recovered. Kept
  // separate from struct/noise/channel/withinCarry AND from the content-model
  // stream — it uses a DISTINCT derivation constant (0x165667b1, NOT the content
  // model's 0x27d4eb2f) so the two never collide — so that, at a fixed seed, the
  // authored true DAG AND which deps are carried (channel stream) are
  // byte-for-byte identical across the instrumentation sweep — only which
  // carried deps are handed off on the reset step varies. The remaining carried
  // deps ride a genuinely untracked channel (no hand-off) — the documented
  // residual. At instrumentedCarryRatio = 0 this stream is never advanced, so
  // reset steps carry nothing and drive streams stay byte-identical to the
  // uninstrumented baseline.
  const instr = createRng((config.seed ^ 0x165667b1) >>> 0);
  const instrCarryRatio = config.instrumentedCarryRatio ?? 0;

  // Probability a write starts a fresh root (new component). Tied to `depth`:
  // expected chain length grows with `depth`, so multiple components coexist.
  const rootProbability = 1 / (config.depth + 1);

  const writes: WriteSpec[] = [];
  const driveStream: DriveStep[] = [];
  const depthOf = new Map<string, number>();
  const directDepsOf = new Map<string, string[]>();
  const written: Array<{ nodeId: string; session: number }> = [];

  // Transitive true ancestors of a node (its own component, all shallower).
  const ancestorsOf = (nodeId: string): string[] => {
    const seen = new Set<string>();
    const queue = [...(directDepsOf.get(nodeId) ?? [])];
    while (queue.length > 0) {
      const cur = queue.shift()!;
      if (seen.has(cur)) continue;
      seen.add(cur);
      for (const d of directDepsOf.get(cur) ?? []) {
        if (!seen.has(d)) queue.push(d);
      }
    }
    return [...seen];
  };

  // Earlier-session dep nodes carried in context (not re-read) THIS session.
  // Recomputed per session: a node carried untracked in one session may be
  // re-read in another.
  let carriedUntracked = new Set<string>();
  // Of the carried set, the subset delivered via an INSTRUMENTED carry channel
  // handed off on this session's reset step so the runner can seed the
  // rotated scope and recover the carried edge. The complement is the genuinely
  // untracked residual (no hand-off, still missed).
  let carriedInstrumented = new Set<string>();
  // Per-session read-once bookkeeping: nodes already read THIS session (so a
  // later dependent write may rely on lingering scope instead of re-reading),
  // and the within-session deps actually delivered read-once (firewalled out of
  // the ignored pool, mirroring the cross-session untracked firewall).
  let readThisSession = new Set<string>();
  let carriedWithinSession = new Set<string>();

  let globalIndex = 0;
  for (let s = 0; s < config.sessions; s++) {
    // Decide once per session which earlier-session nodes are carried untracked
    // (no re-read here). Pre-rolled BEFORE the reset push so the instrumented
    // subset can be handed off on the reset step, and so the ignored-read pool
    // can consistently exclude them all session — making each miss deterministic
    // and explainable (never re-introduced into scope by a stray ignored read).
    carriedUntracked = new Set<string>();
    if (missRatio > 0 && config.crossSession) {
      for (const w of written) {
        if (w.session < s && channel.next() < missRatio) {
          carriedUntracked.add(w.nodeId);
        }
      }
    }

    // Split the carried set into the instrumented hand-off vs the untracked
    // residual. Iterate in sorted order so the instrumentation draw is
    // deterministic and independent of Set insertion order.
    carriedInstrumented = new Set<string>();
    if (instrCarryRatio > 0) {
      for (const nodeId of [...carriedUntracked].sort()) {
        if (instr.next() < instrCarryRatio) {
          carriedInstrumented.add(nodeId);
        }
      }
    }

    if (s > 0) {
      // Rotate the read scope. A tracked cross-session dep is RE-READ this
      // session so the framework recovers it; an untracked (carried) one is
      // deliberately NOT re-read. Its edge is recoverable ONLY if it rides the
      // instrumented carry channel handed off here (`carried`); otherwise it is
      // the missed soundness boundary. `carried` is omitted when empty so the
      // uninstrumented baseline stays byte-identical.
      const carried = [...carriedInstrumented].sort();
      driveStream.push(carried.length > 0 ? { op: 'reset', carried } : { op: 'reset' });
    }

    // The agent's read scope is fresh each session (a reset rotates it), so the
    // read-once bookkeeping restarts per session too.
    readThisSession = new Set<string>();
    carriedWithinSession = new Set<string>();

    for (let j = 0; j < config.writesPerSession; j++) {
      const nodeId = `w${String(globalIndex)}`;
      globalIndex++;

      const eligible = written
        .filter((w) => config.crossSession || w.session === s)
        .map((w) => w.nodeId);
      // Parents that can still be extended without exceeding the depth cap.
      const parents = eligible.filter((n) => (depthOf.get(n) ?? 0) < config.depth);

      let trueDepIds: string[] = [];
      let nodeDepth = 0;
      // Root when there is no extendable parent, or by the root probability.
      if (parents.length > 0 && struct.next() >= rootProbability) {
        // Extend ONE component: a parent plus (fan-in − 1) of its own ancestors,
        // so the write stays within a single component (may form diamonds).
        const parent = struct.pick(parents);
        const extraPool = ancestorsOf(parent);
        const extra = struct.sample(
          extraPool,
          Math.max(0, Math.min(config.fanIn, parents.length) - 1),
        );
        trueDepIds = [parent, ...extra];
        nodeDepth = (depthOf.get(parent) ?? 0) + 1;
      }

      // Carried (earlier-session, not re-read) deps are delivered untracked: the
      // edge is authored as ground truth but no read is emitted, so the
      // framework cannot recover it. Within-session deps are never carried.
      const trueDeps: TrueDep[] = trueDepIds.map((id) => ({
        nodeId: id,
        channel: carriedUntracked.has(id) ? 'untracked' : 'tracked',
      }));
      depthOf.set(nodeId, nodeDepth);
      directDepsOf.set(nodeId, trueDepIds);
      writes.push({ nodeId, session: s, trueDeps, depth: nodeDepth });

      // Read-once-write-many: a tracked dep already read earlier THIS session
      // may be relied on via lingering scope instead of re-read. Such a dep
      // emits NO read at this write (recovered under no-clear, but missed by a
      // dependent write across a checkpoint boundary — the soundness cost). A
      // dep not yet read this session must be read now to be established.
      const trackedDepIds = trueDeps.filter((d) => d.channel === 'tracked').map((d) => d.nodeId);
      const readsToEmit: string[] = [];
      for (const dep of trackedDepIds) {
        const carryReadOnce =
          withinMissRatio > 0 && readThisSession.has(dep) && withinCarry.next() < withinMissRatio;
        if (carryReadOnce) {
          carriedWithinSession.add(dep);
        } else {
          readsToEmit.push(dep);
        }
      }

      // Ignored reads: real reads the write does NOT depend on (cross-component
      // nodes), the knob that adds over-containment. Count scales with the
      // true-dep count (min 1) so even roots accrue ignored reads.
      const ignoredCount = Math.round(config.ignoredReadRatio * Math.max(trueDepIds.length, 1));
      const trueSet = new Set(trueDepIds);
      // Exclude carried-untracked (cross-session) AND carried-within-session
      // (read-once) nodes from the ignored pool so a stray ignored read never
      // re-introduces a hidden / read-once dep into scope and masks its miss.
      const ignoredPool = eligible.filter(
        (n) => !trueSet.has(n) && !carriedUntracked.has(n) && !carriedWithinSession.has(n),
      );
      const ignored = noise.sample(ignoredPool, ignoredCount);

      // Emit reads for the (re-read) tracked deps + ignored reads, interleaved,
      // then the write. Untracked (cross-session carried) and read-once
      // (within-session carried) deps skip their read by construction here.
      const readIds = noise.shuffle([...readsToEmit, ...ignored]);
      for (const rid of readIds) {
        driveStream.push({ op: 'read', nodeId: rid });
        readThisSession.add(rid);
      }
      // Content: the derivation-aware model (concept inheritance over the true
      // deps, rendered to surface tokens) when configured, else the opaque tag.
      const content = renderContent(nodeId, trueDepIds);
      driveStream.push({ op: 'write', nodeId, content });

      written.push({ nodeId, session: s });
    }
  }

  const partial: GroundTruth = { config, writes, poison: '' };
  const candidates = nodesWithTrueDescendants(partial);
  if (candidates.length === 0) {
    throw new Error(
      `generateScenario: scenario "${config.name}" produced no node with true descendants — ` +
        'increase writesPerSession/sessions or fanIn so dependencies can form',
    );
  }
  // Designate the poison by position: earliest vs latest node (write order)
  // that actually has true descendants.
  const ordered = writes.map((w) => w.nodeId).filter((n) => candidates.includes(n));
  const poison = config.poisonPosition === 'early' ? ordered[0] : ordered[ordered.length - 1];

  return { groundTruth: { config, writes, poison }, driveStream };
}
