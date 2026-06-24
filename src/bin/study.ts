#!/usr/bin/env node
/**
 * `npm run study` — reproduce / vary the TTP read-relevance gate study (§3.1).
 *
 * Loads the committed default config (the v0.2 forest-mid sweep), applies any
 * CLI overrides, runs the seeded oracle + content-derivation gate across the
 * (surface-fidelity × threshold) sweep, prints the tradeoff table, and writes
 * the result JSON. Deterministic from seed: same flags → identical numbers.
 *
 * Because the ORACLE authors ground truth, precision / recall / over-containment
 * ARE reported here. (The real-trace path — `npm run trace` — cannot.)
 *
 * Usage:
 *   npm run study
 *   npm run study -- --quick
 *   npm run study -- --topology chain-deep --session-length 400
 *   npm run study -- --seeds 1,2,3 --fidelities 0,1 --thresholds 0.5
 *   npm run study -- --config path/to/config.json --out results/my-run.json
 */

import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { runReadRelStudy } from '../study/study.js';
import { reportTradeoff } from '../study/report.js';
import {
  parseReadRelConfig,
  quickConfig,
  applyOverrides,
  namedTopology,
  ConfigError,
  type ConfigOverrides,
} from '../study/config.js';
import type { ReadRelConfig } from '../study/types.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..', '..');
const DEFAULT_CONFIG = join(ROOT, 'config', 'default-study.json');
const RESULTS_DIR = join(ROOT, 'results');

function fail(message: string): never {
  console.error(`error: ${message}`);
  process.exit(1);
}

interface Flags {
  config?: string;
  out?: string;
  quick: boolean;
  overrides: ConfigOverrides;
}

function parseNumList(v: string, flag: string): number[] {
  const out = v.split(',').map((s) => Number(s.trim()));
  if (out.some((n) => !Number.isFinite(n)))
    fail(`${flag} must be a comma-separated list of numbers`);
  return out;
}

function parseFlags(argv: string[]): Flags {
  const flags: Flags = { quick: false, overrides: {} };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = (): string => {
      const v = argv[++i];
      if (v === undefined) fail(`${a} requires a value`);
      return v;
    };
    switch (a) {
      case '--quick':
        flags.quick = true;
        break;
      case '--config':
        flags.config = next();
        break;
      case '--out':
        flags.out = next();
        break;
      case '--seeds':
        flags.overrides.seeds = parseNumList(next(), a);
        break;
      case '--session-length':
        flags.overrides.sessionLength = Number(next());
        break;
      case '--topology':
        flags.overrides.topology = namedTopology(next());
        break;
      case '--ignored-read-ratio':
        flags.overrides.ignoredReadRatio = Number(next());
        break;
      case '--fidelities':
        flags.overrides.surfaceFidelities = parseNumList(next(), a);
        break;
      case '--thresholds':
        flags.overrides.thresholds = parseNumList(next(), a);
        break;
      case '--help':
      case '-h':
        console.log(USAGE);
        process.exit(0);
        break;
      default:
        fail(`unknown flag "${a}" (see --help)`);
    }
  }
  return flags;
}

const USAGE = `npm run study -- [flags]

  --quick                       fast smoke sweep (2 seeds, small session)
  --config <path>               load a study config JSON
  --out <path>                  write result JSON here (default results/<name>.json)
  --seeds 1,2,3                 override the seed set
  --session-length <n>          writes in the single no-reset session
  --topology <name>             forest-wide | forest-mid | chain-deep
  --ignored-read-ratio <r>      incidental-read web ratio
  --fidelities 0,0.5,1          surface-fidelity f sweep
  --thresholds 0.3,0.6          gate threshold sweep (0 baseline always included)`;

function main(): void {
  const flags = parseFlags(process.argv.slice(2));

  let config: ReadRelConfig;
  try {
    if (flags.quick) {
      config = applyOverrides(quickConfig(), flags.overrides);
    } else {
      const path = flags.config ?? DEFAULT_CONFIG;
      const base = parseReadRelConfig(JSON.parse(readFileSync(path, 'utf8')), path);
      config = applyOverrides(base, flags.overrides);
    }
  } catch (err) {
    if (err instanceof ConfigError) fail(err.message);
    throw err;
  }

  console.log(
    `TTP read-relevance study — config "${config.name}" (seeds ${config.seeds.join(',')})`,
  );
  const result = runReadRelStudy(config);
  reportTradeoff(result);

  mkdirSync(RESULTS_DIR, { recursive: true });
  const outPath = flags.out ? resolve(flags.out) : join(RESULTS_DIR, `${config.name}.json`);
  writeFileSync(outPath, `${JSON.stringify(result, null, 2)}\n`);
  console.log(`\nWrote results → ${outPath}`);
}

main();
