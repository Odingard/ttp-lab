/**
 * Study-config parsing + validation (extracted from the v0.2 read-relevance
 * CLI). Every config field is validated at the JSON boundary so a malformed
 * config fails loudly rather than silently producing wrong numbers.
 *
 * Depends on: ./types.ts.
 */

import type { ReadRelConfig, Topology } from './types.js';
import { TOPOLOGIES } from './types.js';

export class ConfigError extends Error {}

function asRecord(raw: unknown, where: string): Record<string, unknown> {
  if (typeof raw !== 'object' || raw === null) {
    throw new ConfigError(`${where}: expected a JSON object`);
  }
  return raw as Record<string, unknown>;
}

function num(obj: Record<string, unknown>, k: string, where: string): number {
  const v = obj[k];
  if (typeof v !== 'number' || !Number.isFinite(v)) {
    throw new ConfigError(`${where}: "${k}" must be a finite number`);
  }
  return v;
}

function numArray(obj: Record<string, unknown>, k: string, where: string): number[] {
  const v = obj[k];
  if (
    !Array.isArray(v) ||
    !v.every((x): x is number => typeof x === 'number' && Number.isFinite(x))
  ) {
    throw new ConfigError(`${where}: "${k}" must be an array of finite numbers`);
  }
  return v;
}

function topology(raw: unknown, where: string): Topology {
  const obj = asRecord(raw, `${where}.topology`);
  if (typeof obj.label !== 'string')
    throw new ConfigError(`${where}: topology.label must be a string`);
  return { label: obj.label, depth: num(obj, 'depth', where), fanIn: num(obj, 'fanIn', where) };
}

/** Parse + validate a raw JSON object into a {@link ReadRelConfig}. */
export function parseReadRelConfig(raw: unknown, where: string): ReadRelConfig {
  const obj = asRecord(raw, where);
  if (typeof obj.name !== 'string') throw new ConfigError(`${where}: "name" must be a string`);
  const thresholds = numArray(obj, 'thresholds', where);
  if (!thresholds.includes(0)) {
    throw new ConfigError(`${where}: "thresholds" must include 0 (the all-reads baseline)`);
  }
  return {
    name: obj.name,
    seeds: numArray(obj, 'seeds', where),
    topology: topology(obj.topology, where),
    sessionLength: num(obj, 'sessionLength', where),
    ignoredReadRatio: num(obj, 'ignoredReadRatio', where),
    thresholds,
    surfaceFidelities: numArray(obj, 'surfaceFidelities', where),
    inheritFraction: num(obj, 'inheritFraction', where),
    conceptsPerNode: num(obj, 'conceptsPerNode', where),
    sharedVocabRate: num(obj, 'sharedVocabRate', where),
    sharedPool: num(obj, 'sharedPool', where),
  };
}

/** A fast, small sweep for smoke runs (`--quick`). */
export function quickConfig(): ReadRelConfig {
  return {
    name: 'quick',
    seeds: [1337, 7],
    topology: TOPOLOGIES['forest-mid'],
    sessionLength: 60,
    ignoredReadRatio: 1,
    thresholds: [0, 0.3, 0.6, 0.9],
    surfaceFidelities: [0, 0.5, 1],
    inheritFraction: 0.6,
    conceptsPerNode: 6,
    sharedVocabRate: 0.15,
    sharedPool: 50,
  };
}

/** Knobs a user can override from the command line. */
export interface ConfigOverrides {
  seeds?: number[];
  sessionLength?: number;
  topology?: Topology;
  ignoredReadRatio?: number;
  surfaceFidelities?: number[];
  thresholds?: number[];
}

/** Apply CLI overrides onto a base config (thresholds always re-include 0). */
export function applyOverrides(base: ReadRelConfig, ov: ConfigOverrides): ReadRelConfig {
  const thresholds = ov.thresholds
    ? [...new Set([0, ...ov.thresholds])].sort((a, b) => a - b)
    : base.thresholds;
  return {
    ...base,
    ...(ov.seeds ? { seeds: ov.seeds } : {}),
    ...(ov.sessionLength !== undefined ? { sessionLength: ov.sessionLength } : {}),
    ...(ov.topology ? { topology: ov.topology } : {}),
    ...(ov.ignoredReadRatio !== undefined ? { ignoredReadRatio: ov.ignoredReadRatio } : {}),
    ...(ov.surfaceFidelities ? { surfaceFidelities: ov.surfaceFidelities } : {}),
    thresholds,
  };
}

/** Resolve a named topology (`forest-wide` | `forest-mid` | `chain-deep`). */
export function namedTopology(label: string): Topology {
  const t = TOPOLOGIES[label];
  if (!t) {
    throw new ConfigError(
      `unknown topology "${label}" (expected one of: ${Object.keys(TOPOLOGIES).join(', ')})`,
    );
  }
  return t;
}
