/**
 * Console rendering for a read-relevance study result (the printed §3.1 table).
 *
 * Depends on: ./types.ts.
 */

import type { ReadRelResult, ReadRelPoint } from './types.js';
import type { TrialStats } from './timing.js';

function pct(s: TrialStats): string {
  return `${s.median.toFixed(0)}%[${s.min.toFixed(0)}-${s.max.toFixed(0)}]`;
}

function thr(t: number): string {
  return t === 0 ? 'base' : t.toFixed(2);
}

/** Print the (surface-fidelity × threshold) tradeoff table to stdout. */
export function reportTradeoff(result: ReadRelResult): void {
  const e = result.env;
  console.log(
    `\nEnvelope: ${e.platform}/${e.arch} | ${e.cpuModel} ×${String(e.cpuCount)} | ` +
      `${String(e.totalMemGB)} GB | Node ${e.node}`,
  );
  console.log(
    `Topology: ${result.config.topology.label} (depth ${String(
      result.config.topology.depth,
    )}, fanIn ${String(result.config.topology.fanIn)}) | ` +
      `session ${String(result.config.sessionLength)} | ignoredReadRatio ${String(
        result.config.ignoredReadRatio,
      )} | seeds ${result.config.seeds.join(',')}`,
  );

  console.log('\nTRADEOFF — content-derivation gate vs all-reads baseline (oracle-scored)');
  console.log('  edgeP/edgeR = dependency-edge precision/recall; B(p) = poison blast radius');
  console.log('  B(p)P/B(p)R = poison-blast precision/recall; |B(p)| = poison blast size');
  console.log(
    '  paraR = edge recall on ZERO-overlap (paraphrased) true deps — the gate blind spot',
  );

  const fidelities = [...new Set(result.tradeoff.map((p) => p.surfaceFidelity))];
  for (const f of fidelities) {
    const rows = result.tradeoff.filter((p) => p.surfaceFidelity === f);
    const zero = rows[0]?.zeroOverlapTrueEdgePct.median ?? 0;
    console.log(
      `\n  surfaceFidelity f=${f.toFixed(2)}  (zero-overlap true deps: ${zero.toFixed(0)}%)`,
    );
    const header = [
      'thr'.padEnd(5),
      'edgeP'.padStart(12),
      'edgeR'.padStart(12),
      'B(p)P'.padStart(12),
      'B(p)R'.padStart(12),
      '|B(p)|'.padStart(8),
      'paraR'.padStart(12),
    ].join('  ');
    console.log('  ' + header);
    console.log('  ' + '-'.repeat(header.length));
    for (const p of rows) {
      console.log('  ' + row(p));
    }
  }
}

function row(p: ReadRelPoint): string {
  return [
    thr(p.threshold).padEnd(5),
    pct(p.edgePrecisionPct).padStart(12),
    pct(p.edgeRecallPct).padStart(12),
    pct(p.poisonPrecisionPct).padStart(12),
    pct(p.poisonRecallPct).padStart(12),
    p.frameworkBlast.median.toFixed(0).padStart(8),
    pct(p.paraphrasedEdgeRecallPct).padStart(12),
  ].join('  ');
}
