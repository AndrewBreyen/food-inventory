import assert from 'node:assert/strict';
import { test } from 'node:test';
import { applyScannerModeCommand, chooseScannerModeFromDialog, scanModeCommand } from '../src/scan-commands.js';

test('mode QR labels map to a scanner mode and destination', () => {
  assert.deepEqual(scanModeCommand('PANTRY-MODE-ADD'), { mode: 'add' });
  assert.deepEqual(scanModeCommand(' pantrY-mode-remove '), { mode: 'remove' });
  assert.deepEqual(scanModeCommand('PANTRY-MODE-AUDIT'), { mode: 'audit' });
  assert.deepEqual(scanModeCommand('PANTRY-MODE-EXPIRATION'), { mode: 'expiration' });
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
    [{ mode: 'expiration' }, 'Scanner mode: Expiration'],
  ];
  for (const [saved, expected] of cases) {
    const choices = [];
    const announced = [];
    const result = await applyScannerModeCommand({ mode: 'add', location: 'Freezer' }, {
      chooseScanMode: async (mode, location) => { choices.push([mode, location]); return saved; },
      announce: message => announced.push(message),
    });
    assert.deepEqual(choices, [['add', 'Freezer']]);
    assert.deepEqual(announced, [expected]);
    assert.equal(result, saved);
  }
});

test('a mode label with no saved mode change is not announced', async () => {
  const announced = [];
  const result = await applyScannerModeCommand({ mode: 'audit' }, {
    chooseScanMode: async () => undefined,
    announce: message => announced.push(message),
  });
  assert.equal(result, undefined);
  assert.deepEqual(announced, []);
});

test('a dialog choice closes the dialog and saves the mode', () => {
  const choices = [];
  let closed = 0;
  chooseScannerModeFromDialog({
    mode: 'add', location: 'Cabinets',
    chooseScanMode: (mode, location) => choices.push([mode, location]),
    closeDialog: () => { closed += 1; },
  });
  assert.equal(closed, 1);
  assert.deepEqual(choices, [['add', 'Cabinets']]);
});
