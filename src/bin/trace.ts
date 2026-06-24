#!/usr/bin/env node
/**
 * `npm run trace -- <file>` — run record → trace → contain on a real
 * agent-memory trace and print BEHAVIOR ONLY.
 *
 * Prints the dependency graph, the poison's blast radius B(p), the quarantine
 * set, the untouched/clean set, and the containment audit log. It does NOT —
 * and cannot — print precision / recall / over-containment: a real trace has no
 * ground truth to score against (see README "Scope & Limits"). That refusal is
 * enforced in code below by {@link assertNoAccuracyMetrics}, which fails the run
 * if any accuracy term ever reaches the output.
 *
 * Usage:
 *   npm run trace -- examples/coding-agent.trace.json
 *   npm run trace -- examples/research-assistant.trace.json --threshold 0.5
 *   npm run trace -- my-trace.json --checkpoint-interval 20 --json
 */

import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { parseTraceFile, TraceValidationError } from '../trace/schema.js';
import type { TraceFile } from '../trace/schema.js';
import { runTrace, traceEvidence } from '../trace/run.js';
import type { TraceReport } from '../trace/run.js';

function fail(message: string): never {
  console.error(`error: ${message}`);
  process.exit(1);
}

/**
 * The unbreakable §6 line, made code: accuracy metrics are UNDEFINED on real
 * traces, so they must never appear in trace output. If any accuracy term ever
 * reaches here, the run hard-fails rather than emitting a fabricated number.
 */
const FORBIDDEN_ACCURACY =
  /\b(precision|recall|over-?containment|f1[\s-]?score|ground[\s-]?truth)\b/i;
function assertNoAccuracyMetrics(text: string): void {
  if (FORBIDDEN_ACCURACY.test(text)) {
    fail(
      'refusing to emit accuracy metrics on a real trace — there is no ground truth to score ' +
        'against (the trace path reports behavior only; see README "Scope & Limits")',
    );
  }
}

interface Flags {
  file: string;
  threshold: number;
  checkpointInterval?: number;
  json: boolean;
  emitEvidence?: string;
}

function parseFlags(argv: string[]): Flags {
  let file: string | undefined;
  let threshold = 0;
  let checkpointInterval: number | undefined;
  let json = false;
  let emitEvidence: string | undefined;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--threshold') {
      threshold = Number(argv[++i]);
      if (!Number.isFinite(threshold)) fail('--threshold must be a number');
    } else if (a === '--checkpoint-interval') {
      checkpointInterval = Number(argv[++i]);
      if (!Number.isFinite(checkpointInterval)) fail('--checkpoint-interval must be a number');
    } else if (a === '--emit-evidence') {
      emitEvidence = argv[++i];
      if (emitEvidence === undefined) fail('--emit-evidence requires a path');
    } else if (a === '--json') {
      json = true;
    } else if (a === '--help' || a === '-h') {
      console.log(USAGE);
      process.exit(0);
    } else if (a.startsWith('--')) {
      fail(`unknown flag "${a}" (see --help)`);
    } else if (file === undefined) {
      file = a;
    } else {
      fail(`unexpected argument "${a}"`);
    }
  }
  if (file === undefined) fail(`missing trace file\n\n${USAGE}`);
  return {
    file,
    threshold,
    json,
    ...(checkpointInterval === undefined ? {} : { checkpointInterval }),
    ...(emitEvidence === undefined ? {} : { emitEvidence }),
  };
}

const USAGE = `npm run trace -- <file> [flags]

  <file>                        path to an agent-memory trace JSON (see README)
  --threshold <t>               apply the content-derivation gate (0 = all-reads, default)
  --checkpoint-interval <C>     clear read-scope every C writes
  --emit-evidence <path>        write a DSA-PEAS record stream (verify with: npm run validate)
  --json                        print the raw behavior report as JSON

Reports behavior only: dependency graph, blast radius B(p), quarantine set,
clean set, and audit log. No accuracy metrics (no ground truth on real traces).`;

function renderReport(r: TraceReport): string {
  const lines: string[] = [];
  lines.push(`TRACE: ${r.name ?? '(unnamed)'}`);
  lines.push(`  poison       : ${r.poison}`);
  lines.push(
    `  gate         : ${r.threshold > 0 ? `on (threshold ${r.threshold})` : 'off (all-reads upper bound)'}`,
  );
  lines.push(`  writes       : ${String(r.nodes.length)}`);
  lines.push(`  edges        : ${String(r.edges.length)}`);
  lines.push('');
  lines.push(`  blast radius B(p)  (${String(r.blastRadius.length)}): ${fmtSet(r.blastRadius)}`);
  lines.push(`  quarantined        (${String(r.quarantined.length)}): ${fmtSet(r.quarantined)}`);
  lines.push(`  untouched / clean  (${String(r.clean.length)}): ${fmtSet(r.clean)}`);
  lines.push('');
  lines.push('  dependency edges:');
  for (const e of r.edges) lines.push(`    ${e}`);
  lines.push('');
  lines.push('  containment audit log (append-only):');
  for (const a of r.audit) {
    lines.push(
      `    quarantine ${a.nodeId.padEnd(12)} cause=${a.sourcePoisonId} ` +
        `ts=${String(a.timestamp)} reason="${a.reason}"`,
    );
  }
  return lines.join('\n');
}

function fmtSet(items: readonly string[]): string {
  return items.length === 0 ? '∅' : `{ ${items.join(', ')} }`;
}

function main(): void {
  const argv = process.argv.slice(2);
  const flags = parseFlags(argv);

  const runOptions = {
    threshold: flags.threshold,
    ...(flags.checkpointInterval !== undefined
      ? { checkpointInterval: flags.checkpointInterval }
      : {}),
  };

  let report: TraceReport;
  let trace: TraceFile;
  try {
    const raw: unknown = JSON.parse(readFileSync(resolve(flags.file), 'utf8'));
    trace = parseTraceFile(raw, flags.file);
    report = runTrace(trace, runOptions);
  } catch (err) {
    if (err instanceof TraceValidationError) fail(err.message);
    if (err instanceof SyntaxError) fail(`invalid JSON in ${flags.file}: ${err.message}`);
    throw err;
  }

  const output = flags.json ? JSON.stringify(report, null, 2) : renderReport(report);
  // Enforce the behavior-only contract before anything is printed.
  assertNoAccuracyMetrics(output);
  console.log(output);

  if (flags.emitEvidence !== undefined) {
    const records = traceEvidence(trace, runOptions);
    writeFileSync(resolve(flags.emitEvidence), JSON.stringify(records, null, 2) + '\n');
    console.error(`wrote DSA-PEAS record stream: ${flags.emitEvidence}`);
  }
}

main();
