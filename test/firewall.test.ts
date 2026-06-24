/**
 * Firewall: the trace path is structurally unable to access ground truth.
 *
 * This statically verifies that no module on the real-trace path (engine, gate,
 * trace, trace CLI) imports the oracle, the study, or the metrics — the only
 * sources of ground truth. With no oracle reachable, accuracy is uncomputable,
 * so the trace path cannot emit precision/recall/over-containment even in
 * principle. It also asserts the trace CLI keeps its in-code accuracy refusal.
 */

import { readFileSync, readdirSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { describe, it, expect } from 'vitest';

const HERE = dirname(fileURLToPath(import.meta.url));
const SRC = join(HERE, '..', 'src');

function walk(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...walk(p));
    else if (p.endsWith('.ts')) out.push(p);
  }
  return out;
}

const IMPORT_RE = /^\s*import\b[^;]*?from\s*['"]([^'"]+)['"]/gm;

function importsOf(file: string): string[] {
  const text = readFileSync(file, 'utf8');
  const out: string[] = [];
  let m: RegExpExecArray | null;
  IMPORT_RE.lastIndex = 0;
  while ((m = IMPORT_RE.exec(text)) !== null) out.push(m[1]);
  return out;
}

describe('behavior-only firewall', () => {
  const FORBIDDEN_FOR_TRACE = /(oracle|metrics|\/study\/)/;
  const tracePathDirs = ['engine', 'gate', 'trace', 'dsa_peas'];

  for (const sub of tracePathDirs) {
    it(`src/${sub} never imports oracle / study / metrics`, () => {
      for (const file of walk(join(SRC, sub))) {
        for (const spec of importsOf(file)) {
          expect(
            FORBIDDEN_FOR_TRACE.test(spec),
            `${file} imports "${spec}" — the trace path must not reach ground truth`,
          ).toBe(false);
        }
      }
    });
  }

  for (const cli of ['trace.ts', 'validate.ts']) {
    it(`the ${cli} CLI never imports oracle / study / metrics`, () => {
      for (const spec of importsOf(join(SRC, 'bin', cli))) {
        expect(FORBIDDEN_FOR_TRACE.test(spec), `bin/${cli} imports "${spec}"`).toBe(false);
      }
    });
  }

  it('the DSA-PEAS validator is self-contained (node:crypto only)', () => {
    for (const spec of importsOf(join(SRC, 'dsa_peas', 'validator.ts'))) {
      expect(spec, `validator.ts imports "${spec}" — the validator must stay dependency-free`).toBe(
        'node:crypto',
      );
    }
  });

  it('the trace CLI keeps its in-code accuracy refusal', () => {
    const cli = readFileSync(join(SRC, 'bin', 'trace.ts'), 'utf8');
    expect(cli).toMatch(/assertNoAccuracyMetrics/);
    expect(cli).toMatch(/FORBIDDEN_ACCURACY/);
  });
});
