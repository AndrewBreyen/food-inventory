// Prints a sheet of UUID QR codes for Avery 8460 labels.
//
//   node scripts/generate-code-sheet.mjs              one sheet (30 codes)
//   node scripts/generate-code-sheet.mjs --sheets 2   two sheets (60 codes)
//   node scripts/generate-code-sheet.mjs --out output/pdf/codessheets/pantry-label-codes.pdf
//
// Each code is four random letters or digits, a hyphen, and four more (for
// example K7M2-9QXA). Link a printed code to an item with the "Link label"
// button on the Scan screen. The QR code holds only the label code.
import { randomInt } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { avery8460, buildLabelSheetPdf } from './avery-8460-sheet.mjs';
import { labelAlphabet } from '../src/labels.js';

const root = fileURLToPath(new URL('../', import.meta.url));
export const defaultOutput = 'output/pdf/codessheets/pantry-label-codes.pdf';

// Four random letters or digits, a hyphen, then four more. The alphabet leaves
// out 0, 1, I, L, and O so the code is easy to read and type.
export function randomLabelCode() {
  let text = '';
  for (let i = 0; i < 8; i++) text += labelAlphabet[randomInt(labelAlphabet.length)];
  return `${text.slice(0, 4)}-${text.slice(4)}`;
}

export function parseArgs(argv) {
  const options = { sheets: 1, out: defaultOutput };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--sheets') {
      const value = Number(argv[++i]);
      if (!Number.isInteger(value) || value < 1 || value > 100) throw new Error('--sheets must be a whole number from 1 to 100.');
      options.sheets = value;
    } else if (arg === '--out') {
      const value = argv[++i];
      if (!value) throw new Error('--out needs a file path.');
      options.out = value;
    } else if (arg === '--help' || arg === '-h') {
      options.help = true;
    } else {
      throw new Error(`Unknown option: ${arg}`);
    }
  }
  return options;
}

export async function generateSheet({ sheets = 1, out = defaultOutput, generate = randomLabelCode } = {}) {
  const total = sheets * avery8460.perSheet;
  const codes = [];
  const seen = new Set();
  while (codes.length < total) {
    const code = generate();
    if (seen.has(code)) continue;
    seen.add(code);
    codes.push(code);
  }
  const file = resolve(root, out);
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, buildLabelSheetPdf(codes));
  return { file, codes };
}

async function main() {
  try {
    const options = parseArgs(process.argv.slice(2));
    if (options.help) {
      console.log('Usage: node scripts/generate-code-sheet.mjs [--sheets N] [--out FILE]');
      return;
    }
    const { file, codes } = await generateSheet(options);
    console.log(`Wrote ${codes.length} label codes (${options.sheets} Avery 8460 sheet${options.sheets === 1 ? '' : 's'}).`);
    console.log(file);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  await main();
}
