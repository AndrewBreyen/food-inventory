import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

// A code change needs a test change with it. CSS, docs, and config files are not code.
const codeFile = file => /^(src|server|scripts)\//.test(file) && /\.(js|jsx|mjs|cjs)$/.test(file);
const testFile = file => /^test\/(.+\.)?test\.js$/.test(file);

// Returns the code files when the change has no test change, and nothing otherwise.
export function codeWithoutTests(files) {
  const code = files.filter(codeFile);
  return code.length > 0 && !files.some(testFile) ? code : [];
}

function changedFiles(base) {
  return execFileSync('git', ['diff', '--name-only', `${base}...HEAD`], { encoding: 'utf8' })
    .split('\n').map(line => line.trim()).filter(Boolean);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const base = process.argv[2] || 'main';
  let missing;
  try {
    missing = codeWithoutTests(changedFiles(base));
  } catch {
    console.error(`Cannot compare with "${base}". Fetch it first, or pass the base branch as the first argument.`);
    process.exit(2);
  }
  if (missing.length) {
    console.error('Code changed with no test change. Add or update a test in test/ for these files:');
    for (const file of missing) console.error(`  ${file}`);
    process.exit(1);
  }
  console.log(`Every code change has a test change (compared with ${base}).`);
}
