import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { barcodeFromScanEvent, isAndroidApp } from '../src/hooks/useHardwareScanner.js';

test('only the Android app listens for hardware scans', () => {
  assert.equal(isAndroidApp('android', true), true);
  assert.equal(isAndroidApp('ios', true), false);
  assert.equal(isAndroidApp('web', false), false);
  assert.equal(isAndroidApp('android', false), false);
});

test('hardware scan events keep the barcode and drop whitespace', () => {
  assert.equal(barcodeFromScanEvent({ barcode: ' 852789008087\n' }), '852789008087');
  assert.equal(barcodeFromScanEvent({ barcode: '   ' }), null);
  assert.equal(barcodeFromScanEvent({ barcode: 123 }), null);
  assert.equal(barcodeFromScanEvent({}), null);
  assert.equal(barcodeFromScanEvent(null), null);
});

test('Android backups do not include app data or sign-in tokens', async () => {
  const manifest = await readFile('android/app/src/main/AndroidManifest.xml', 'utf8');
  assert.match(manifest, /android:allowBackup="false"/);
});

test('the Android hardware scanner does not log barcodes or broadcast extras', async () => {
  const source = await readFile('android/app/src/main/java/com/andrewbreyen/foodinventory/HardwareScannerPlugin.java', 'utf8');
  assert.doesNotMatch(source, /android\.util\.Log|\bLog\.|describeExtras|FoodInventoryScan/);
});
