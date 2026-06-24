/**
 * Agent-memory trace schema + boundary validator.
 *
 * A trace is a documented, dependency-free JSON description of the memory
 * reads/writes an agent performed, plus the id of the write to treat as the
 * poison. It is converted into capture-engine events and run through
 * record → trace → contain. NO ground truth is present or expected — the trace
 * path reports BEHAVIOR ONLY.
 *
 * Schema (see README "Trace schema"):
 *   {
 *     "name": "my-agent-session",        // optional label
 *     "poison": "w3",                     // id of the designated poisoned write
 *     "events": [
 *       { "op": "write", "id": "w0", "content": "user goal: ..." },
 *       { "op": "read",  "id": "w0" },
 *       { "op": "write", "id": "w1", "content": "plan derived from w0 ..." },
 *       { "op": "read",  "id": "ext", "content": "external doc text" },
 *       { "op": "reset" },               // new session: clears read-scope
 *       { "op": "checkpoint" }           // frontier checkpoint: clears read-scope
 *     ]
 *   }
 *
 * A `read` observes the value last written to its `id` (the agent's memory
 * store), unless an explicit `content` is given (for externally-sourced reads).
 * A `write` stores `content` under `id`; ids should be unique per write.
 *
 * Depends on: ../engine/capture.ts (MemoryEvent).
 */

import type { MemoryEvent } from '../engine/capture.js';

/** One event in a trace file. */
export type TraceEvent =
  | { readonly op: 'write'; readonly id: string; readonly content: string }
  | { readonly op: 'read'; readonly id: string; readonly content?: string }
  | { readonly op: 'reset'; readonly carried?: readonly string[] }
  | { readonly op: 'checkpoint' };

/** A full agent-memory trace. */
export interface TraceFile {
  readonly name?: string;
  /** The id of the write to treat as the poison whose blast radius is contained. */
  readonly poison: string;
  readonly events: readonly TraceEvent[];
}

export class TraceValidationError extends Error {}

function asRecord(raw: unknown, where: string): Record<string, unknown> {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new TraceValidationError(`${where}: expected an object`);
  }
  return raw as Record<string, unknown>;
}

function str(obj: Record<string, unknown>, k: string, where: string): string {
  const v = obj[k];
  if (typeof v !== 'string' || v.length === 0) {
    throw new TraceValidationError(`${where}: "${k}" must be a non-empty string`);
  }
  return v;
}

function parseEvent(raw: unknown, where: string): TraceEvent {
  const obj = asRecord(raw, where);
  const op = obj.op;
  switch (op) {
    case 'write':
      return { op, id: str(obj, 'id', where), content: contentOf(obj, where, true) };
    case 'read': {
      const id = str(obj, 'id', where);
      return obj.content === undefined
        ? { op, id }
        : { op, id, content: contentOf(obj, where, false) };
    }
    case 'reset':
      return obj.carried === undefined ? { op } : { op, carried: strArray(obj.carried, where) };
    case 'checkpoint':
      return { op };
    default:
      throw new TraceValidationError(
        `${where}: "op" must be one of write | read | reset | checkpoint (got ${JSON.stringify(op)})`,
      );
  }
}

function contentOf(obj: Record<string, unknown>, where: string, required: boolean): string {
  const v = obj.content;
  if (v === undefined && !required) return '';
  if (typeof v !== 'string') {
    throw new TraceValidationError(`${where}: "content" must be a string`);
  }
  return v;
}

function strArray(raw: unknown, where: string): string[] {
  if (!Array.isArray(raw) || !raw.every((x): x is string => typeof x === 'string')) {
    throw new TraceValidationError(`${where}: "carried" must be an array of strings`);
  }
  return raw;
}

/** Validate + parse a raw JSON value into a {@link TraceFile}. */
export function parseTraceFile(raw: unknown, where = 'trace'): TraceFile {
  const obj = asRecord(raw, where);
  const poison = str(obj, 'poison', where);
  if (!Array.isArray(obj.events)) {
    throw new TraceValidationError(`${where}: "events" must be an array`);
  }
  const events = obj.events.map((e, i) => parseEvent(e, `${where}.events[${String(i)}]`));
  if (!events.some((e) => e.op === 'write' && e.id === poison)) {
    throw new TraceValidationError(
      `${where}: poison "${poison}" must be the id of a write event in the trace`,
    );
  }
  return obj.name === undefined
    ? { poison, events }
    : { name: str(obj, 'name', where), poison, events };
}

/** Convert validated trace events into capture-engine memory events. */
export function toMemoryEvents(trace: TraceFile): MemoryEvent[] {
  return trace.events.map((e): MemoryEvent => {
    switch (e.op) {
      case 'write':
        return { op: 'write', nodeId: e.id, content: e.content };
      case 'read':
        return e.content === undefined
          ? { op: 'read', nodeId: e.id }
          : { op: 'read', nodeId: e.id, content: e.content };
      case 'reset':
        return e.carried === undefined ? { op: 'reset' } : { op: 'reset', carried: e.carried };
      case 'checkpoint':
        return { op: 'checkpoint' };
    }
  });
}
