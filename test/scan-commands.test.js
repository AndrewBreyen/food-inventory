import assert from 'node:assert/strict';
import { test } from 'node:test';
import { applyScannerModeCommand, scanModeCommand, scanModes, scannerModeOptions } from '../src/scan-commands.js';

test('scanner mode options are the single list of modes and labels', () => {
  assert.deepEqual(scanModes, ['add', 'remove', 'audit', 'waste']);
  assert.deepEqual(scannerModeOptions.map(option => option.id), scanModes);
  assert.deepEqual(scannerModeOptions.map(option => option.label), ['Add', 'Remove', 'Audit', 'Waste']);
  assert.deepEqual(scannerModeOptions.map(option => option.buttonLabel), ['＋ Add', '− Remove', 'Audit', 'Waste']);
  assert.deepEqual(scannerModeOptions.map(option => option.submitLabel), ['Add item', 'Remove item', 'Check barcode', 'Waste item']);
});

test('mode QR labels map to a scanner mode and destination', () => {
  assert.deepEqual(scanModeCommand('PANTRY-MODE-ADD'), { mode: 'add' });
  assert.deepEqual(scanModeCommand(' pantrY-mode-remove '), { mode: 'remove' });
  assert.deepEqual(scanModeCommand('PANTRY-MODE-AUDIT'), { mode: 'audit' });
  assert.deepEqual(scanModeCommand('PANTRY-MODE-WASTE'), { mode: 'waste' });
  assert.equal(scanModeCommand('PANTRY-MODE-EXPIRATION'), null);
  assert.deepEqual(scanModeCommand('PANTRY-MODE-FRIDGE'), { mode: 'add', location: 'Fridge' });
  assert.deepEqual(scanModeCommand('PANTRY-MODE-FREEZER'), { mode: 'add', location: 'Freezer' });
  assert.deepEqual(scanModeCommand('PANTRY-MODE-CABINETS'), { mode: 'add', location: 'Cabinets' });
  assert.equal(scanModeCommand('012345678901'), null);
  assert.equal(scanModeCommand(''), null);
  assert.equal(scanModeCommand(null), null);
});

test('saved mode-label changes announce the new mode and destination', async () => {
  const cases = [
    [{ mode: 'add', location: 'Fridge' }, 'Scanner mode: Add to Fridge'],
    [{ mode: 'add' }, 'Scanner mode: Add'],
    [{ mode: 'remove' }, 'Scanner mode: Remove'],
    [{ mode: 'audit' }, 'Scanner mode: Audit'],
    [{ mode: 'waste' }, 'Scanner mode: Waste'],
  ];
  for (const [saved, expected] of cases) {
    const choices = [];
    const announced = [];
    await applyScannerModeCommand({ mode: 'add', location: 'Freezer' }, {
      chooseScanMode: async (mode, location) => { choices.push([mode, location]); return saved; },
      announce: message => announced.push(message),
    });
    assert.deepEqual(choices, [['add', 'Freezer']]);
    assert.deepEqual(announced, [expected]);
  }
});

test('a mode label with no saved mode change is not announced', async () => {
  const announced = [];
  await applyScannerModeCommand({ mode: 'audit' }, {
    chooseScanMode: async () => undefined,
    announce: message => announced.push(message),
  });
  assert.deepEqual(announced, []);
});
