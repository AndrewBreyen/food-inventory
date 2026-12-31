import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isLabelCode, labelAlphabet, labelCodePattern, labelKey, normalizeLabelCode } from '../src/labels.js';

const uuid = '123e4567-e89b-42d3-a456-426614174000';

test('a short label code is four letters or digits, a hyphen, and four more', () => {
  assert.equal(normalizeLabelCode('K7M2-9QXA'), 'K7M2-9QXA');
  assert.equal(normalizeLabelCode(' k7m2-9qxa '), 'K7M2-9QXA');
  assert.equal(normalizeLabelCode('K7M29QXA'), null, 'a scan needs the hyphen');
  assert.equal(normalizeLabelCode('K7M2-9QX'), null);
  assert.equal(normalizeLabelCode('K7M2-9QXAA'), null);
  assert.equal(normalizeLabelCode('K7M0-9QXA'), null, '0 is not in the label alphabet');
  assert.equal(normalizeLabelCode('K7MI-9QXA'), null, 'I is not in the label alphabet');
  assert.equal(normalizeLabelCode('K7ML-9QXA'), null, 'L is not in the label alphabet');
  assert.equal(normalizeLabelCode('K7MO-9QXA'), null, 'O is not in the label alphabet');
  assert.equal(normalizeLabelCode('0123-4567'), null);
  assert.equal(normalizeLabelCode('012345678901'), null);
  assert.equal(normalizeLabelCode(''), null);
  assert.equal(normalizeLabelCode(null), null);
  assert.equal(normalizeLabelCode(123), null);
});

test('a hand-typed label code gets its hyphen and capital letters', () => {
  assert.equal(normalizeLabelCode('k7m29qxa', { typed: true }), 'K7M2-9QXA');
  assert.equal(normalizeLabelCode(' k7m2 9qxa ', { typed: true }), 'K7M2-9QXA');
  assert.equal(normalizeLabelCode('K7M2-9QXA', { typed: true }), 'K7M2-9QXA');
  assert.equal(normalizeLabelCode('K7M0-9QXA', { typed: true }), null);
  assert.equal(normalizeLabelCode('K7M29QX', { typed: true }), null);
  assert.equal(normalizeLabelCode(null, { typed: true }), null);
});

test('UUID label codes from the first sheet still work', () => {
  assert.equal(normalizeLabelCode(uuid), uuid);
  assert.equal(normalizeLabelCode(` ${uuid.toUpperCase()} `), uuid);
  assert.equal(normalizeLabelCode('123E4567-E89B-42D3-A456-426614174000'), uuid);
  assert.equal(normalizeLabelCode('123e4567e89b42d3a456426614174000'), null);
  assert.equal(normalizeLabelCode('123e4567-e89b-42d3-a456-42661417400z'), null);
});

test('label helpers recognize and key a code', () => {
  assert.equal(isLabelCode('K7M2-9QXA'), true);
  assert.equal(isLabelCode(uuid), true);
  assert.equal(isLabelCode('PANTRY-MODE-ADD'), false);
  assert.equal(labelKey('K7M2-9QXA'), 'LABEL#K7M2-9QXA');
  assert.equal(labelAlphabet.length, 31);
  assert.equal(/[01ILO]/.test(labelAlphabet), false);
  assert.ok(labelCodePattern.test('K7M2-9QXA'));
  assert.ok(labelCodePattern.test(uuid));
});
