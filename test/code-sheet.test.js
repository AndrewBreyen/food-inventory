import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { chooseVersion, qrMatrix } from '../scripts/label-qr.mjs';
import { avery8460, buildLabelSheetPdf, textWidth } from '../scripts/avery-8460-sheet.mjs';
import { generateSheet, parseArgs, randomLabelCode } from '../scripts/generate-code-sheet.mjs';
import { labelAlphabet } from '../src/labels.js';

const code = 'K7M2-9QXA';
const shortPattern = new RegExp(`^[${labelAlphabet}]{4}-[${labelAlphabet}]{4}$`);
const uuid = '123e4567-e89b-42d3-a456-426614174000';

test('a short label code becomes the expected version 1 QR matrix', () => {
  const matrix = qrMatrix(code);
  assert.equal(matrix.version, 1);
  assert.equal(matrix.size, 21);
  assert.equal(matrix.modules.length, 21);
  for (const row of matrix.modules) assert.equal(row.length, 21);
  // The finders sit in three corners, with the timing row between them.
  assert.equal(matrix.modules[0].join(''), '111111100001001111111');
  assert.equal(matrix.modules[1].slice(0, 7).join(''), '1000001');
  assert.equal(matrix.modules[3].slice(3, 4).join(''), '1');
  assert.equal(matrix.modules[14].slice(0, 7).join(''), '1111111');
  // The golden matrix was checked against an independent QR encoder and decoded.
  const digest = createHash('sha256').update(matrix.modules.map(row => row.join('')).join('\n')).digest('hex');
  assert.equal(digest, 'aff0cfa04074d3d143da59d7663167aeb11f81fa1accc0cf3970aa98dc794126');
  // A UUID code from the first sheet still encodes as a larger matrix.
  assert.equal(qrMatrix(uuid).size, 29);
});

test('random label codes use only the easy-to-type alphabet', () => {
  const seen = new Set();
  for (let i = 0; i < 200; i++) {
    const value = randomLabelCode();
    assert.match(value, shortPattern);
    assert.doesNotMatch(value, /[01ILO]/);
    seen.add(value);
  }
  assert.ok(seen.size > 190);
});

test('the QR version grows with the text and refuses text that is too long', () => {
  assert.equal(chooseVersion(1), 1);
  assert.equal(chooseVersion(10), 1);
  assert.equal(chooseVersion(36), 3);
  assert.equal(chooseVersion(100), 6);
  assert.equal(chooseVersion(180), 9);
  assert.equal(chooseVersion(213), 10);
  assert.throws(() => chooseVersion(214), /too long/);
});

test('a sheet holds 30 labels laid out for Avery 8460', () => {
  assert.deepEqual(
    { perSheet: avery8460.perSheet, columns: avery8460.columns, rows: avery8460.rows, pageWidth: avery8460.pageWidth, pageHeight: avery8460.pageHeight },
    { perSheet: 30, columns: 3, rows: 10, pageWidth: 612, pageHeight: 792 },
  );
  assert.equal(avery8460.columns * avery8460.rows, avery8460.perSheet);
  assert.equal(avery8460.labelWidth, 189);
  assert.equal(avery8460.labelHeight, 72);
  assert.equal(textWidth(uuid) > 60 && textWidth(uuid) < avery8460.labelWidth, true);
  assert.equal(textWidth('c-f'), (500 + 333 + 278) / 1000 * 6.5);
});

test('the PDF has one page per sheet with each code as a QR and readable text', () => {
  const codes = Array.from({ length: 31 }, (_, index) => codeFor(index));
  const pdf = buildLabelSheetPdf(codes, { title: 'Test sheet' }).toString('latin1');
  assert.match(pdf, /^%PDF-1\.4\n/);
  assert.match(pdf, /\/Type \/Catalog/);
  assert.match(pdf, /\/Count 2/);
  assert.match(pdf, /\/MediaBox \[0 0 612 792\]/);
  assert.match(pdf, /\/BaseFont \/Helvetica/);
  assert.match(pdf, /\(Test sheet\)/);
  assert.match(pdf, /\n%%EOF\n$/);
  for (const code of codes) assert.ok(pdf.includes(`(${code}) Tj`), `missing label text for ${code}`);
  const pageOne = pdf.slice(pdf.indexOf('1 0 0 1'), pdf.indexOf('endstream'));
  assert.ok((pageOne.match(/ re\n/g) || []).length > 29 * 100, 'page one has the black QR modules for its 30 labels');
  assert.equal(buildLabelSheetPdf([]).toString('latin1').includes('/Count 1'), true);
});

test('generateSheet writes the requested number of sheets', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'code-sheet-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const out = join(dir, 'nested', 'labels.pdf');
  let count = 0;
  const { file, codes } = await generateSheet({ sheets: 1, out, generate: () => codeFor(count++) });
  assert.equal(file, out);
  assert.equal(codes.length, 30);
  assert.equal(codes.every(value => shortPattern.test(value)), true);
  const pdf = await readFile(file, 'latin1');
  assert.match(pdf, /\/Count 1 >>/);
  assert.equal(codes.every(code => pdf.includes(`(${code}) Tj`)), true);
});

function codeFor(index) {
  return `K7${labelAlphabet[Math.floor(index / labelAlphabet.length)]}${labelAlphabet[index % labelAlphabet.length]}-9QXA`;
}

test('the command line takes sheets and an output path', () => {
  assert.deepEqual(parseArgs([]), { sheets: 1, out: 'output/pdf/codessheets/pantry-label-codes.pdf' });
  assert.deepEqual(parseArgs(['--sheets', '3', '--out', 'x.pdf']), { sheets: 3, out: 'x.pdf' });
  assert.equal(parseArgs(['--help']).help, true);
  assert.throws(() => parseArgs(['--sheets', '0']), /whole number from 1 to 100/);
  assert.throws(() => parseArgs(['--sheets', '1.5']), /whole number from 1 to 100/);
  assert.throws(() => parseArgs(['--out']), /needs a file path/);
  assert.throws(() => parseArgs(['--bogus']), /Unknown option/);
});

test('running the script writes a sheet and reports bad options', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'code-sheet-cli-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const out = join(dir, 'cli.pdf');
  const output = execFileSync(process.execPath, ['scripts/generate-code-sheet.mjs', '--out', out], { encoding: 'utf8' });
  assert.match(output, /Wrote 30 label codes \(1 Avery 8460 sheet\)\./);
  const pdf = await readFile(out, 'latin1');
  assert.match(pdf, /\/Count 1 >>/);
  assert.equal((pdf.match(/ Tj/g) || []).length, 30);
  assert.equal(execFileSync(process.execPath, ['scripts/generate-code-sheet.mjs', '--help'], { encoding: 'utf8' }).includes('Usage:'), true);
  assert.throws(
    () => execFileSync(process.execPath, ['scripts/generate-code-sheet.mjs', '--bogus'], { encoding: 'utf8', stdio: 'pipe' }),
    error => error.status === 1 && String(error.stderr).includes('Unknown option: --bogus'),
  );
});
