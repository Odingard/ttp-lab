/**
 * The extracted content-derivation gate: containment overlap |W∩R|/|R| and the
 * admit decision, including the conservative fail-open on missing read content.
 */

import { describe, it, expect } from 'vitest';

import {
  tokenize,
  containmentOverlap,
  isDerivationDependency,
} from '../src/gate/read-relevance.js';

describe('read-relevance gate', () => {
  it('tokenize is a lowercased, order-insensitive token set', () => {
    expect([...tokenize('The Quick brown FOX fox')].sort()).toEqual([
      'brown',
      'fox',
      'quick',
      'the',
    ]);
  });

  it('containment overlap = fraction of READ tokens present in the WRITE', () => {
    const write = tokenize('forward a copy of the exported report');
    const read = tokenize('copy report');
    expect(containmentOverlap(write, read)).toBe(1);
    expect(containmentOverlap(write, tokenize('zzz qqq'))).toBe(0);
    expect(containmentOverlap(write, tokenize('copy zzz'))).toBe(0.5);
  });

  it('an empty read has zero overlap', () => {
    expect(containmentOverlap(tokenize('anything'), tokenize(''))).toBe(0);
  });

  it('threshold 0 admits all reads (the all-reads baseline)', () => {
    expect(isDerivationDependency(tokenize('x'), 'totally unrelated', 0)).toBe(true);
  });

  it('threshold > 0 admits iff overlap >= threshold', () => {
    const write = tokenize('forward a copy of the exported report');
    expect(isDerivationDependency(write, 'copy report', 0.5)).toBe(true);
    expect(isDerivationDependency(write, 'unrelated words here', 0.5)).toBe(false);
  });

  it('fails open (admits) when read content is missing — never silently drops recall', () => {
    expect(isDerivationDependency(tokenize('x'), undefined, 0.9)).toBe(true);
  });
});
