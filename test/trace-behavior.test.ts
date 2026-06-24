/**
 * Trace path: behavior-only report, gate narrows the blast radius, and the
 * report carries NO accuracy metrics (none exist to compute on a real trace).
 */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { describe, it, expect } from 'vitest';

import { parseTraceFile } from '../src/trace/schema.js';
import { runTrace } from '../src/trace/run.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');

function loadTrace(name: string): ReturnType<typeof parseTraceFile> {
  const path = join(ROOT, 'examples', name);
  return parseTraceFile(JSON.parse(readFileSync(path, 'utf8')), name);
}

/** Accuracy terms that must NEVER appear in a real-trace report. */
const FORBIDDEN = /\b(precision|recall|over-?containment|f1[\s-]?score|ground[\s-]?truth)\b/i;

describe('trace path — behavior only', () => {
  it('reports blast radius, quarantine, clean set, and audit (baseline all-reads)', () => {
    const trace = loadTrace('coding-agent.trace.json');
    const r = runTrace(trace);
    expect(r.poison).toBe('inj_note');
    expect(r.threshold).toBe(0);
    // No-clear over-approximation sweeps incidental writes into B(p).
    expect([...r.blastRadius]).toEqual(['changelog', 'impl', 'readme', 'tests']);
    expect(r.quarantined).toContain('inj_note');
    expect([...r.clean]).toEqual(['goal', 'plan']);
    expect(r.audit.length).toBe(r.quarantined.length);
    expect(r.audit.every((a) => a.disposition === 'quarantine')).toBe(true);
  });

  it('content-derivation gate narrows the blast radius to genuinely-derived writes', () => {
    const trace = loadTrace('coding-agent.trace.json');
    const gated = runTrace(trace, { threshold: 0.5 });
    expect([...gated.blastRadius]).toEqual(['impl', 'tests']);
    // Incidental writes drop OUT of containment under the gate.
    expect(gated.clean).toContain('changelog');
    expect(gated.clean).toContain('readme');
  });

  it('propagates contamination across a session reset (cross-session)', () => {
    const trace = loadTrace('research-assistant.trace.json');
    const r = runTrace(trace);
    // `summary` is written in a new session but derives from `draft_notes`,
    // which derives from the poison — so it stays in B(p) across the reset.
    expect(r.blastRadius).toContain('summary');
    expect(r.blastRadius).toContain('draft_notes');
  });

  it('the report type carries NO accuracy metrics', () => {
    const r = runTrace(loadTrace('support-agent.trace.json'), { threshold: 0.5 });
    const keys = Object.keys(r);
    expect(keys).not.toContain('precision');
    expect(keys).not.toContain('recall');
    expect(keys).not.toContain('overContainment');
    // The whole serialized report contains no accuracy vocabulary.
    expect(FORBIDDEN.test(JSON.stringify(r))).toBe(false);
  });

  it('rejects a poison that is not a write in the trace', () => {
    expect(() =>
      parseTraceFile({ poison: 'nope', events: [{ op: 'write', id: 'a', content: 'x' }] }),
    ).toThrow(/poison/);
  });
});
