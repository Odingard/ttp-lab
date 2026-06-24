/**
 * DSA-PEAS standalone conformance validator — tests.
 *
 *   1. Unit: the canonical byte derivations, AL2 commitment + AL3 signature
 *      checks, and the blast-radius superset / no-false-negative property.
 *   2. Parity: the vendored validator (which imports only `node:crypto`) is
 *      byte-for-byte equivalent to the lab's extracted ledger commitment on
 *      honest records — pinning the wire format to what the engine emits.
 *   3. Stream/examples: a real trace export validates as conformant, and the
 *      committed signed example files validate end-to-end (AL2 + AL3), so they
 *      can never silently drift from the spec.
 */

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { generateKeyPairSync, sign as edSign, createPublicKey, type KeyObject } from 'node:crypto';

import {
  canonicalDeps,
  computeCommitment,
  authorshipMessage,
  verifyCommitment,
  verifyAuthorship,
  isSigned,
  computeBlastRadius,
  findBlastRadiusLeak,
  validateRecord,
  validateStream,
  type DsaPeasRecord,
  type DsaPeasKeyring,
} from '../src/dsa_peas/validator.js';
import { computeCommitment as engineCommitment } from '../src/engine/ledger.js';
import { traceEvidence } from '../src/trace/run.js';
import { parseTraceFile, type TraceFile } from '../src/trace/schema.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');

function loadTrace(name: string): TraceFile {
  const raw: unknown = JSON.parse(readFileSync(join(ROOT, 'examples', name), 'utf8'));
  return parseTraceFile(raw, name);
}

function pem(key: KeyObject): string {
  return key.export({ type: 'spki', format: 'pem' }).toString();
}

function signAs(privateKey: KeyObject, commitment: string, author: string): string {
  return edSign(null, authorshipMessage(commitment, author), privateKey).toString('base64');
}

function makeSigned(deps: readonly string[], author: string, privateKey: KeyObject): DsaPeasRecord {
  const contentHash = `c-${author}-${deps.join('|')}`;
  const commitment = computeCommitment(contentHash, deps);
  return {
    nodeId: `node-${author}-${String(deps.length)}`,
    sessionId: 's1',
    trustLevel: 'trusted',
    source: author,
    contentHash,
    timestamp: 1,
    deps,
    commitment,
    author,
    signature: signAs(privateKey, commitment, author),
  };
}

describe('DSA-PEAS canonical byte derivations', () => {
  it('canonicalizes deps: de-duplicated and lexicographically sorted', () => {
    expect(canonicalDeps(['b', 'a', 'b', 'c', 'a'])).toEqual(['a', 'b', 'c']);
  });

  it('commitment is invariant to dep ordering and duplication', () => {
    expect(computeCommitment('h', ['x', 'y', 'z'])).toBe(
      computeCommitment('h', ['z', 'y', 'x', 'z']),
    );
  });

  it('commitment changes when content or deps change', () => {
    const base = computeCommitment('h', ['x']);
    expect(computeCommitment('h2', ['x'])).not.toBe(base);
    expect(computeCommitment('h', ['x', 'y'])).not.toBe(base);
  });

  it('matches the engine commitment byte-for-byte (parity)', () => {
    for (const [h, deps] of [
      ['hash-a', []],
      ['hash-b', ['d1']],
      ['hash-c', ['z', 'a', 'm', 'a']],
    ] as const) {
      expect(computeCommitment(h, deps)).toBe(engineCommitment(h, deps));
    }
  });
});

describe('AL2 — tamper-evident commitment', () => {
  const rec: DsaPeasRecord = {
    nodeId: 'n1',
    sessionId: 's1',
    trustLevel: 'unknown',
    source: 'tool:x',
    contentHash: 'abc123',
    timestamp: 1,
    deps: ['d1', 'd2'],
    commitment: computeCommitment('abc123', ['d1', 'd2']),
  };

  it('accepts a well-formed commitment', () => {
    expect(verifyCommitment(rec)).toBe(true);
  });

  it('rejects a mutated contentHash or mutated deps', () => {
    expect(verifyCommitment({ ...rec, contentHash: 'tampered' })).toBe(false);
    expect(verifyCommitment({ ...rec, deps: ['d1'] })).toBe(false);
    expect(verifyCommitment({ ...rec, deps: ['d1', 'd2', 'd3'] })).toBe(false);
  });

  it('accepts reordered/duplicated deps (canonicalization)', () => {
    expect(verifyCommitment({ ...rec, deps: ['d2', 'd1', 'd2'] })).toBe(true);
  });

  it('validateRecord surfaces AL2 mutation checks and marks unsigned AL3 n/a', () => {
    const r = validateRecord(rec, {});
    expect(r.al2.pass).toBe(true);
    expect(r.al2.checks.map((c) => c.name)).toContain('content-mutation-rejected');
    expect(r.al2.checks.map((c) => c.name)).toContain('deps-mutation-rejected');
    expect(r.al3.applicable).toBe(false);
    expect(isSigned(rec)).toBe(false);
  });
});

describe('AL3 — authorship-provable signature', () => {
  const kp = generateKeyPairSync('ed25519');
  const author = 'agent:signer';
  const keyring: DsaPeasKeyring = { [author]: pem(kp.publicKey) };
  const rec = makeSigned(['d1'], author, kp.privateKey);

  it('verifies an honest signature against the claimed author key', () => {
    expect(verifyAuthorship(rec, keyring)).toBe(true);
    expect(validateRecord(rec, keyring).al3.pass).toBe(true);
  });

  it('rejects altered author / content / deps', () => {
    expect(verifyAuthorship({ ...rec, author: 'agent:other' }, keyring)).toBe(false);
    expect(verifyAuthorship({ ...rec, contentHash: 'x' }, keyring)).toBe(false);
    expect(verifyAuthorship({ ...rec, deps: [...rec.deps, 'extra'] }, keyring)).toBe(false);
  });

  it('rejects an unknown author and a missing keyring', () => {
    expect(verifyAuthorship(rec, {})).toBe(false);
    expect(verifyAuthorship({ ...rec, author: 'nobody' }, keyring)).toBe(false);
  });

  it('rejects a signature forged by a different key, and a malformed signature', () => {
    const attacker = generateKeyPairSync('ed25519');
    expect(
      verifyAuthorship(
        { ...rec, signature: signAs(attacker.privateKey, rec.commitment, author) },
        keyring,
      ),
    ).toBe(false);
    expect(verifyAuthorship({ ...rec, signature: 'not-base64-!!!' }, keyring)).toBe(false);
  });
});

describe('blast radius — superset / no false negatives', () => {
  function skeleton(id: string, deps: readonly string[]): DsaPeasRecord {
    return {
      nodeId: id,
      sessionId: 's',
      trustLevel: 'unknown',
      source: 'x',
      contentHash: id,
      timestamp: 1,
      deps,
      commitment: computeCommitment(id, deps),
    };
  }
  // root → a → b ; root → c ; b → d
  const stream: DsaPeasRecord[] = [
    skeleton('root', []),
    skeleton('a', ['root']),
    skeleton('b', ['a']),
    skeleton('c', ['root']),
    skeleton('d', ['b']),
  ];

  it('computes the full forward-reachable set', () => {
    expect(new Set(computeBlastRadius(stream, 'root'))).toEqual(new Set(['a', 'b', 'c', 'd']));
    expect(new Set(computeBlastRadius(stream, 'a'))).toEqual(new Set(['b', 'd']));
    expect(new Set(computeBlastRadius(stream, 'c'))).toEqual(new Set());
  });

  it('reports no blast-radius leak on a consistent stream and is cycle-safe', () => {
    expect(findBlastRadiusLeak(stream)).toBeNull();
    const cyclic = [skeleton('p', ['q']), skeleton('q', ['p'])];
    expect(() => computeBlastRadius(cyclic, 'p')).not.toThrow();
    expect(new Set(computeBlastRadius(cyclic, 'p'))).toEqual(new Set(['q']));
  });
});

describe('trace export + committed examples conform', () => {
  it('a real trace export validates as conformant (AL2, blast-radius superset)', () => {
    const records = traceEvidence(loadTrace('coding-agent.trace.json'), { threshold: 0.5 });
    const report = validateStream(records, {});
    expect(report.pass).toBe(true);
    expect(report.al2Pass).toBe(true);
    expect(report.blastRadiusSuperset).toBe(true);
    expect(report.signedCount).toBe(0); // the lab never signs (no private keys)
  });

  it('detects a tampered record in a trace export', () => {
    const records = traceEvidence(loadTrace('coding-agent.trace.json'));
    const tampered = records.map((r, i) => (i === 0 ? { ...r, contentHash: 'deadbeef' } : r));
    expect(validateStream(tampered, {}).al2Pass).toBe(false);
  });

  it('committed signed example files validate end-to-end (AL2 + AL3)', () => {
    const records = JSON.parse(
      readFileSync(join(ROOT, 'spec/dsa-peas/examples/records.json'), 'utf8'),
    ) as DsaPeasRecord[];
    const keyring = JSON.parse(
      readFileSync(join(ROOT, 'spec/dsa-peas/examples/keyring.json'), 'utf8'),
    ) as DsaPeasKeyring;
    const report = validateStream(records, keyring);
    expect(report.pass).toBe(true);
    expect(report.al2Pass).toBe(true);
    expect(report.al3Pass).toBe(true);
    expect(report.blastRadiusSuperset).toBe(true);
    expect(report.signedCount).toBeGreaterThan(0);
    for (const v of Object.values(keyring)) {
      expect(() => createPublicKey(v)).not.toThrow();
    }
  });
});
