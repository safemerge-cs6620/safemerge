import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeLine, fingerprint, addFingerprints, compareFindings, describe, hasOpenHigh } from '../src/fingerprints.js';

const F = (ruleId, file, line, severity = 'HIGH') => ({ ruleId, file, line, severity });

test('normalizeLine trims and collapses whitespace', () => {
  assert.equal(normalizeLine('   const  key =\t"x";  '), 'const key = "x";');
});

test('re-indenting or moving a line keeps its fingerprint', () => {
  const a = addFingerprints([F('SECRET', 'a.js', 1)], { 'a.js': 'const key = "abc";' });
  const b = addFingerprints([F('SECRET', 'a.js', 3)], { 'a.js': '\n\n    const key   = "abc";' });
  assert.equal(a[0].fingerprint, b[0].fingerprint);
});

test('a different file, rule, or line content changes the fingerprint', () => {
  const base = fingerprint('SECRET', 'a.js', 'const key = "abc";');
  assert.notEqual(base, fingerprint('SECRET', 'b.js', 'const key = "abc";'));
  assert.notEqual(base, fingerprint('EVAL', 'a.js', 'const key = "abc";'));
  assert.notEqual(base, fingerprint('SECRET', 'a.js', 'const key = "xyz";'));
});

test('identical matches in one file count once', () => {
  const out = addFingerprints([F('SECRET', 'a.js', 1), F('SECRET', 'a.js', 2)], { 'a.js': 'x = 1\nx = 1' });
  assert.equal(out.length, 1);
  assert.match(out[0].findingKey, /^a\.js#[0-9a-f]{32}$/);
});

test('compareFindings splits new, existing, and fixed', () => {
  const contents = { 'a.js': 'one\ntwo\nthree' };
  const before = addFingerprints([F('R1', 'a.js', 1), F('R2', 'a.js', 2)], contents);
  const now = addFingerprints([F('R1', 'a.js', 1), F('R3', 'a.js', 3)], contents);
  const r = compareFindings(now, before);
  assert.deepEqual(r.newFindings.map((f) => f.ruleId), ['R3']);
  assert.deepEqual(r.existing.map((f) => f.ruleId), ['R1']);
  assert.deepEqual(r.fixed.map((f) => f.ruleId), ['R2']);
});

test('every open finding in a removed file is fixed', () => {
  const before = addFingerprints([F('R1', 'gone.js', 1), F('R2', 'gone.js', 2)], { 'gone.js': 'a\nb' });
  const r = compareFindings([], before);
  assert.equal(r.fixed.length, 2);
  assert.equal(r.newFindings.length, 0);
});

test('describe and hasOpenHigh', () => {
  const r = {
    newFindings: [F('A', 'a.js', 1), F('B', 'a.js', 2, 'MEDIUM')],
    existing: [F('C', 'a.js', 3)],
    fixed: [F('D', 'a.js', 4)],
  };
  assert.equal(describe(r), '1 new HIGH, 1 existing HIGH, 1 new MEDIUM/LOW, 1 fixed');
  assert.equal(hasOpenHigh(r), true);
  const clean = { newFindings: [], existing: [], fixed: [F('D', 'a.js', 4)] };
  assert.equal(describe(clean), '1 fixed');
  assert.equal(hasOpenHigh(clean), false);
  assert.equal(describe({ newFindings: [], existing: [], fixed: [] }), 'No findings in the changed files');
});
