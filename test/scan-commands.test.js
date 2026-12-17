import assert from 'node:assert/strict';
import { test } from 'node:test';
import { scanModeCommand } from '../src/scan-commands.js';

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
