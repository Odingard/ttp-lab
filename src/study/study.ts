/**
 * Read-relevance study runner — the §3.1 reproduction.
 *
 * Extracted from the TTP v0.2 read-relevance study. For each surface
 * fidelity `f` and seed, it generates the (content-bearing) scenario ONCE on
 * the REAL seeded oracle, then replays it once per gate threshold through the
 * REAL capture engine — the authored DAG and read/write structure are identical
 * across thresholds, only the gate's admit decision changes, so every gated
 * cell is directly comparable to the threshold-0 (all-reads) baseline at the
 * same `f`. The framework's recorded edges and B(p) are scored against the
 * oracle's authored ground truth.
 *
 * Because the oracle AUTHORS ground truth, precision / recall / over-containment
 * are well-defined here. The paraphrase blind spot (zero-overlap true deps at
 * low `f`) is measured directly as a recall floor, not avoided.
 *
 * Depends on: ../oracle/*, ../gate/read-relevance.ts, ../engine/capture.ts,
 *             ./timing.ts, ./types.ts.
 */

import os from 'node:os';

import { generateScenario } from '../oracle/generator.js';
import type { Scenario, ScenarioConfig } from '../oracle/types.js';
import { trueBlastRadius, trueEdges } from '../oracle/types.js';
import { scoreNode, scoreScenario } from '../oracle/metrics.js';
import { containmentOverlap, tokenize } from '../gate/read-relevance.js';
import { CaptureEngine } from '../engine/capture.js';
import type { MemoryEvent } from '../engine/capture.js';
import { summarize } from './timing.js';
import type { ReadRelConfig, ReadRelPoint, ReadRelResult, StudyEnv } from './types.js';

/** Build the scenario config for a given fidelity `f` (DAG identical across f). */
function scenarioConfig(cfg: ReadRelConfig, seed: number, surfaceFidelity: number): ScenarioConfig {
  return {
    name: `readrel-${cfg.topology.label}`,
    seed,
    sessions: 1,
    writesPerSession: cfg.sessionLength,
    fanIn: cfg.topology.fanIn,
    depth: cfg.topology.depth,
    ignoredReadRatio: cfg.ignoredReadRatio,
    poisonPosition: 'early',
    crossSession: false,
    contentModel: {
      inheritFraction: cfg.inheritFraction,
      surfaceFidelity,
      conceptsPerNode: cfg.conceptsPerNode,
      sharedVocabRate: cfg.sharedVocabRate,
      sharedPool: cfg.sharedPool,
    },
  };
}

function edgeKey(from: string, to: string): string {
  return `${from}->${to}`;
}

/** Authored content per node, taken from the drive stream's write steps. */
function contentByNode(scenario: Scenario): Map<string, string> {
  const map = new Map<string, string>();
  for (const step of scenario.driveStream) {
    if (step.op === 'write') {
      map.set(step.nodeId, step.content);
    }
  }
  return map;
}

/**
 * True edges split by whether their dep→write surface overlap is ZERO (fully
 * paraphrased — the gate's blind spot). Independent of any threshold: measured
 * from authored content with the same tokenizer the gate uses.
 */
function classifyTrueEdges(scenario: Scenario): {
  trueKeys: Set<string>;
  zeroOverlapKeys: Set<string>;
} {
  const content = contentByNode(scenario);
  const trueKeys = new Set<string>();
  const zeroOverlapKeys = new Set<string>();
  const tokenCache = new Map<string, ReturnType<typeof tokenize>>();
  const toks = (nodeId: string): ReturnType<typeof tokenize> => {
    let t = tokenCache.get(nodeId);
    if (!t) {
      t = tokenize(content.get(nodeId) ?? '');
      tokenCache.set(nodeId, t);
    }
    return t;
  };
  for (const e of trueEdges(scenario.groundTruth)) {
    const key = edgeKey(e.from, e.to);
    trueKeys.add(key);
    if (containmentOverlap(toks(e.to), toks(e.from)) === 0) {
      zeroOverlapKeys.add(key);
    }
  }
  return { trueKeys, zeroOverlapKeys };
}

/** Edge-level precision/recall of the framework's recorded deps vs true edges. */
function scoreEdges(
  trueKeys: Set<string>,
  zeroOverlapKeys: Set<string>,
  fwKeys: Set<string>,
): {
  precision: number;
  recall: number;
  frameworkEdges: number;
  trueEdges: number;
  zeroOverlapTrueEdgePct: number;
  paraphrasedRecall: number;
} {
  let inter = 0;
  for (const e of fwKeys) {
    if (trueKeys.has(e)) inter++;
  }
  let paraInter = 0;
  for (const e of zeroOverlapKeys) {
    if (fwKeys.has(e)) paraInter++;
  }
  return {
    precision: fwKeys.size > 0 ? (inter / fwKeys.size) * 100 : 100,
    recall: trueKeys.size > 0 ? (inter / trueKeys.size) * 100 : 100,
    frameworkEdges: fwKeys.size,
    trueEdges: trueKeys.size,
    zeroOverlapTrueEdgePct: trueKeys.size > 0 ? (zeroOverlapKeys.size / trueKeys.size) * 100 : 0,
    paraphrasedRecall: zeroOverlapKeys.size > 0 ? (paraInter / zeroOverlapKeys.size) * 100 : 100,
  };
}

/** Per-seed accumulators for one (fidelity × threshold) cell. */
interface Acc {
  edgePrecision: number[];
  edgeRecall: number[];
  frameworkEdges: number[];
  trueEdges: number[];
  poisonPrecision: number[];
  poisonRecall: number[];
  poisonOver: number[];
  frameworkBlast: number[];
  meanNodePrecision: number[];
  meanNodeRecall: number[];
  zeroOverlapTrueEdgePct: number[];
  paraphrasedRecall: number[];
}

function emptyAcc(): Acc {
  return {
    edgePrecision: [],
    edgeRecall: [],
    frameworkEdges: [],
    trueEdges: [],
    poisonPrecision: [],
    poisonRecall: [],
    poisonOver: [],
    frameworkBlast: [],
    meanNodePrecision: [],
    meanNodeRecall: [],
    zeroOverlapTrueEdgePct: [],
    paraphrasedRecall: [],
  };
}

function toPoint(surfaceFidelity: number, threshold: number, a: Acc): ReadRelPoint {
  return {
    surfaceFidelity,
    threshold,
    edgePrecisionPct: summarize(a.edgePrecision),
    edgeRecallPct: summarize(a.edgeRecall),
    frameworkEdges: summarize(a.frameworkEdges),
    trueEdgeCount: summarize(a.trueEdges),
    poisonPrecisionPct: summarize(a.poisonPrecision),
    poisonRecallPct: summarize(a.poisonRecall),
    poisonOverContainmentPct: summarize(a.poisonOver),
    frameworkBlast: summarize(a.frameworkBlast),
    meanNodePrecisionPct: summarize(a.meanNodePrecision),
    meanNodeRecallPct: summarize(a.meanNodeRecall),
    zeroOverlapTrueEdgePct: summarize(a.zeroOverlapTrueEdgePct),
    paraphrasedEdgeRecallPct: summarize(a.paraphrasedRecall),
  };
}

/** Map an oracle drive stream into capture-engine memory events. */
function toEvents(scenario: Scenario): MemoryEvent[] {
  return scenario.driveStream.map((step): MemoryEvent => {
    switch (step.op) {
      case 'write':
        return { op: 'write', nodeId: step.nodeId, content: step.content };
      case 'read':
        return { op: 'read', nodeId: step.nodeId };
      case 'reset':
        return step.carried !== undefined
          ? { op: 'reset', carried: step.carried }
          : { op: 'reset' };
    }
  });
}

/** Score one replay (a fixed scenario under a fixed gate) into a cell's accumulator. */
function accumulate(
  acc: Acc,
  scenario: Scenario,
  engine: CaptureEngine,
  trueKeys: Set<string>,
  zeroOverlapKeys: Set<string>,
): void {
  const e = scoreEdges(trueKeys, zeroOverlapKeys, engine.frameworkEdges());
  acc.edgePrecision.push(e.precision);
  acc.edgeRecall.push(e.recall);
  acc.frameworkEdges.push(e.frameworkEdges);
  acc.trueEdges.push(e.trueEdges);
  acc.zeroOverlapTrueEdgePct.push(e.zeroOverlapTrueEdgePct);
  acc.paraphrasedRecall.push(e.paraphrasedRecall);

  const p = scenario.groundTruth.poison;
  const m = scoreNode(p, trueBlastRadius(scenario.groundTruth, p), engine.frameworkBlastRadius(p));
  acc.poisonPrecision.push((m.precision ?? 1) * 100);
  acc.poisonRecall.push((m.recall ?? 1) * 100);
  acc.poisonOver.push((m.overContainment ?? 0) * 100);
  acc.frameworkBlast.push(m.frameworkSize);

  const scored = scoreScenario(scenario.groundTruth, (n) => engine.frameworkBlastRadius(n));
  acc.meanNodePrecision.push((scored.summary.meanPrecision ?? 1) * 100);
  acc.meanNodeRecall.push((scored.summary.meanRecall ?? 1) * 100);
}

/** Capture the host environment so every figure is reproducible-in-context. */
export function captureEnv(): StudyEnv {
  const cpus = os.cpus();
  return {
    node: process.version,
    platform: os.platform(),
    arch: os.arch(),
    cpuModel: cpus[0]?.model ?? 'unknown',
    cpuCount: cpus.length,
    totalMemGB: Math.round((os.totalmem() / 1024 ** 3) * 10) / 10,
    timestamp: new Date().toISOString(),
  };
}

/** Execute the read-relevance study across the (fidelity × threshold) sweep. */
export function runReadRelStudy(cfg: ReadRelConfig): ReadRelResult {
  const tradeoff: ReadRelPoint[] = [];
  for (const surfaceFidelity of cfg.surfaceFidelities) {
    const cells = new Map<number, Acc>();
    for (const threshold of cfg.thresholds) {
      cells.set(threshold, emptyAcc());
    }
    for (const seed of cfg.seeds) {
      const scenario = generateScenario(scenarioConfig(cfg, seed, surfaceFidelity));
      const events = toEvents(scenario);
      const { trueKeys, zeroOverlapKeys } = classifyTrueEdges(scenario);
      for (const threshold of cfg.thresholds) {
        const engine = new CaptureEngine(threshold > 0 ? { dependencyGate: { threshold } } : {});
        engine.replay(events);
        accumulate(cells.get(threshold)!, scenario, engine, trueKeys, zeroOverlapKeys);
      }
    }
    for (const threshold of cfg.thresholds) {
      tradeoff.push(toPoint(surfaceFidelity, threshold, cells.get(threshold)!));
    }
  }
  return { config: cfg, env: captureEnv(), tradeoff };
}
