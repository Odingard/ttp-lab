/**
 * Parity: the extracted study reproduces the committed v0.2 §3.1 numbers EXACTLY.
 *
 * The fixture `test/fixtures/v0.2-readrel-study.json` is the published v0.2
 * read-relevance study result. This test runs the standalone study on the
 * committed default config and asserts every summary statistic of every cell
 * matches the v0.2 figure to within floating-point epsilon. It also asserts the
 * committed `results/default-study.json` artifact matches v0.2. If either drifts,
 * the build fails — the published numbers are parity-checked, not approximate.
 */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { describe, it, expect, beforeAll } from 'vitest';

import { runReadRelStudy } from '../src/study/study.js';
import { parseReadRelConfig, quickConfig } from '../src/study/config.js';
import type { ReadRelPoint, ReadRelResult } from '../src/study/types.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');

const FIELDS: ReadonlyArray<keyof ReadRelPoint> = [
  'edgePrecisionPct',
  'edgeRecallPct',
  'poisonPrecisionPct',
  'poisonRecallPct',
  'poisonOverContainmentPct',
  'zeroOverlapTrueEdgePct',
  'paraphrasedEdgeRecallPct',
  'frameworkBlast',
  'meanNodePrecisionPct',
  'meanNodeRecallPct',
];
const STATS = ['min', 'p25', 'median', 'p75', 'p95', 'max', 'mean'] as const;
const EPS = 1e-9;

function load(path: string): ReadRelResult {
  return JSON.parse(readFileSync(join(ROOT, path), 'utf8')) as ReadRelResult;
}

function cellKey(p: ReadRelPoint): string {
  return `${p.surfaceFidelity}|${p.threshold}`;
}

function expectParity(actual: readonly ReadRelPoint[], reference: readonly ReadRelPoint[]): void {
  const refByKey = new Map(reference.map((p) => [cellKey(p), p]));
  expect(actual.length).toBe(reference.length);
  for (const p of actual) {
    const r = refByKey.get(cellKey(p));
    expect(r, `missing reference cell ${cellKey(p)}`).toBeDefined();
    for (const f of FIELDS) {
      const a = p[f] as unknown as Record<string, number>;
      const b = r![f] as unknown as Record<string, number>;
      for (const s of STATS) {
        expect(
          Math.abs(a[s] - b[s]),
          `${f}.${s} at ${cellKey(p)}: got ${a[s]}, expected ${b[s]}`,
        ).toBeLessThan(EPS);
      }
    }
  }
}

describe('parity with v0.2 §3.1', () => {
  const v02 = load('test/fixtures/v0.2-readrel-study.json');
  const config = parseReadRelConfig(
    JSON.parse(readFileSync(join(ROOT, 'config/default-study.json'), 'utf8')),
    'config/default-study.json',
  );

  let fresh: ReadRelResult;
  beforeAll(() => {
    fresh = runReadRelStudy(config);
  }, 120_000);

  it('reproduces every v0.2 figure from seed', () => {
    expectParity(fresh.tradeoff, v02.tradeoff);
  });

  it('committed results/default-study.json matches v0.2', () => {
    const committed = load('results/default-study.json');
    expectParity(committed.tradeoff, v02.tradeoff);
  });

  it('reproduces the §3.1 headline (f=1: B(p) precision 34%→100%, over-containment 66%→0, recall held)', () => {
    const at = (f: number, t: number): ReadRelPoint => {
      const p = fresh.tradeoff.find((c) => c.surfaceFidelity === f && c.threshold === t);
      expect(p, `cell f=${f} thr=${t}`).toBeDefined();
      return p!;
    };
    const base = at(1, 0);
    expect(base.poisonPrecisionPct.median).toBeCloseTo(33.67, 1);
    expect(base.poisonOverContainmentPct.median).toBeCloseTo(66.33, 1);
    expect(base.poisonRecallPct.median).toBe(100);

    const gated = at(1, 0.5);
    expect(gated.poisonPrecisionPct.median).toBe(100);
    expect(gated.poisonOverContainmentPct.median).toBe(0);
    expect(gated.poisonRecallPct.median).toBe(100);
  });

  it('is deterministic from seed (two runs are byte-identical)', () => {
    const q = quickConfig();
    const a = JSON.stringify(runReadRelStudy(q).tradeoff);
    const b = JSON.stringify(runReadRelStudy(q).tradeoff);
    expect(a).toBe(b);
  });
});
