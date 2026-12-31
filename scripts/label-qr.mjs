// Minimal QR Code encoder for the printed label sheet. It writes byte-mode
// data with error correction level M and picks the smallest version that fits.
// Based on ISO/IEC 18004. It has no dependencies so the sheet script runs
// with a plain Node.js install.

// Error correction level M: codewords per block and data blocks per version.
// Each entry lists [block count, data codewords per block] for versions 1..10.
const ecPerBlock = [0, 10, 16, 26, 18, 24, 16, 18, 22, 22, 26];
const dataBlocks = [
  null,
  [[1, 16]],
  [[1, 28]],
  [[1, 44]],
  [[2, 32]],
  [[2, 43]],
  [[4, 27]],
  [[4, 31]],
  [[2, 38], [2, 39]],
  [[3, 36], [2, 37]],
  [[4, 43], [1, 44]],
];
const alignmentCenters = [
  null, [], [6, 18], [6, 22], [6, 26], [6, 30], [6, 34], [6, 22, 38], [6, 24, 42], [6, 26, 46], [6, 28, 50],
];
const formatBitsM = 0; // Level M is 00 in the format information.

// Galois field GF(256) with the QR primitive polynomial x^8 + x^4 + x^3 + x^2 + 1.
const gfExp = new Array(512);
const gfLog = new Array(256);
for (let i = 0, value = 1; i < 255; i++) {
  gfExp[i] = value;
  gfLog[value] = i;
  value <<= 1;
  if (value & 0x100) value ^= 0x11d;
}
for (let i = 255; i < 512; i++) gfExp[i] = gfExp[i - 255];

function gfMul(a, b) {
  if (a === 0 || b === 0) return 0;
  return gfExp[gfLog[a] + gfLog[b]];
}

const generatorCache = new Map();

// Generator polynomial for n error correction codewords, highest power first.
function generatorPolynomial(n) {
  if (generatorCache.has(n)) return generatorCache.get(n);
  let poly = [1];
  for (let i = 0; i < n; i++) {
    const next = new Array(poly.length + 1).fill(0);
    for (let j = 0; j < poly.length; j++) {
      next[j] ^= poly[j];
      next[j + 1] ^= gfMul(poly[j], gfExp[i]);
    }
    poly = next;
  }
  generatorCache.set(n, poly);
  return poly;
}

// Splits data codewords into blocks, adds Reed-Solomon error correction to
// each block, and interleaves the result into one codeword stream.
function interleave(dataCodewords, version) {
  const ecCount = ecPerBlock[version];
  const groups = dataBlocks[version];
  const blocks = [];
  let offset = 0;
  let maxData = 0;
  for (const [count, size] of groups) {
    for (let i = 0; i < count; i++) {
      const data = dataCodewords.slice(offset, offset + size);
      offset += size;
      const gen = generatorPolynomial(ecCount);
      const remainder = new Array(ecCount).fill(0);
      for (const byte of data) {
        const factor = byte ^ remainder[0];
        remainder.shift();
        remainder.push(0);
        for (let j = 0; j < ecCount; j++) remainder[j] ^= gfMul(gen[j + 1], factor);
      }
      blocks.push({ data, ec: remainder });
      maxData = Math.max(maxData, data.length);
    }
  }
  const result = [];
  for (let i = 0; i < maxData; i++) {
    for (const block of blocks) if (i < block.data.length) result.push(block.data[i]);
  }
  for (let i = 0; i < ecCount; i++) {
    for (const block of blocks) result.push(block.ec[i]);
  }
  return result;
}

export function chooseVersion(byteLength) {
  for (let version = 1; version <= 10; version++) {
    const capacity = dataBlocks[version].reduce((sum, [count, size]) => sum + count * size, 0);
    const lengthBits = version <= 9 ? 8 : 16;
    if (4 + lengthBits + byteLength * 8 <= capacity * 8) return version;
  }
  throw new Error(`Text is too long for a QR code up to version 10 (${byteLength} bytes).`);
}

function encodeData(bytes, version) {
  const capacity = dataBlocks[version].reduce((sum, [count, size]) => sum + count * size, 0);
  const bits = [];
  const pushBits = (value, count) => {
    for (let i = count - 1; i >= 0; i--) bits.push((value >>> i) & 1);
  };
  pushBits(0b0100, 4); // Byte mode.
  pushBits(bytes.length, version <= 9 ? 8 : 16);
  for (const byte of bytes) pushBits(byte, 8);
  const capacityBits = capacity * 8;
  for (let i = 0; i < 4 && bits.length < capacityBits; i++) bits.push(0);
  while (bits.length % 8 !== 0) bits.push(0);
  const codewords = [];
  for (let i = 0; i < bits.length; i += 8) {
    let byte = 0;
    for (let j = 0; j < 8; j++) byte = (byte << 1) | bits[i + j];
    codewords.push(byte);
  }
  for (let pad = 0; codewords.length < capacity; pad++) codewords.push(pad % 2 === 0 ? 0xec : 0x11);
  return codewords;
}

function versionInformation(version) {
  let remainder = version;
  for (let i = 0; i < 12; i++) remainder = (remainder << 1) ^ ((remainder >>> 11) * 0x1f25);
  return (version << 12) | remainder;
}

function formatInformation(mask) {
  const data = (formatBitsM << 3) | mask;
  let remainder = data;
  for (let i = 0; i < 10; i++) remainder = (remainder << 1) ^ ((remainder >>> 9) * 0x537);
  return ((data << 10) | remainder) ^ 0x5412;
}

const maskTest = [
  (row, col) => (row + col) % 2 === 0,
  (row) => row % 2 === 0,
  (row, col) => col % 3 === 0,
  (row, col) => (row + col) % 3 === 0,
  (row, col) => (Math.floor(row / 2) + Math.floor(col / 3)) % 2 === 0,
  (row, col) => ((row * col) % 2) + ((row * col) % 3) === 0,
  (row, col) => (((row * col) % 2) + ((row * col) % 3)) % 2 === 0,
  (row, col) => (((row + col) % 2) + ((row * col) % 3)) % 2 === 0,
];

// Draws every fixed pattern and marks those cells as function modules.
function baseMatrix(version) {
  const size = 17 + version * 4;
  const modules = Array.from({ length: size }, () => new Array(size).fill(0));
  const fixed = Array.from({ length: size }, () => new Array(size).fill(false));
  const set = (row, col, dark) => {
    if (row < 0 || col < 0 || row >= size || col >= size) return;
    modules[row][col] = dark ? 1 : 0;
    fixed[row][col] = true;
  };
  const finder = (top, left) => {
    for (let row = -1; row <= 7; row++) {
      for (let col = -1; col <= 7; col++) {
        const inside = row >= 0 && row <= 6 && col >= 0 && col <= 6;
        const dark = inside && (row === 0 || row === 6 || col === 0 || col === 6 || (row >= 2 && row <= 4 && col >= 2 && col <= 4));
        set(top + row, left + col, dark);
      }
    }
  };
  finder(0, 0);
  finder(0, size - 7);
  finder(size - 7, 0);
  for (let i = 0; i < size; i++) {
    if (!fixed[6][i]) set(6, i, i % 2 === 0);
    if (!fixed[i][6]) set(i, 6, i % 2 === 0);
  }
  const centers = alignmentCenters[version];
  for (const row of centers) {
    for (const col of centers) {
      if (fixed[row][col]) continue;
      for (let dr = -2; dr <= 2; dr++) {
        for (let dc = -2; dc <= 2; dc++) {
          set(row + dr, col + dc, Math.max(Math.abs(dr), Math.abs(dc)) !== 1);
        }
      }
    }
  }
  // Reserve the format information areas and the dark module.
  for (let i = 0; i <= 8; i++) {
    if (i !== 6) {
      if (!fixed[8][i]) set(8, i, false);
      if (!fixed[i][8]) set(i, 8, false);
    }
  }
  for (let i = 0; i < 8; i++) set(8, size - 1 - i, false);
  for (let i = 0; i < 7; i++) set(size - 1 - i, 8, false);
  set(size - 8, 8, true);
  if (version >= 7) {
    const info = versionInformation(version);
    for (let i = 0; i < 18; i++) {
      const bit = ((info >>> i) & 1) === 1;
      const a = size - 11 + (i % 3);
      const b = Math.floor(i / 3);
      set(a, b, bit);
      set(b, a, bit);
    }
  }
  return { size, modules, fixed };
}

function placeData(base, codewords) {
  const { size, modules, fixed } = base;
  const totalBits = codewords.length * 8;
  let bitIndex = 0;
  let row = size - 1;
  let direction = -1;
  for (let col = size - 1; col > 0; col -= 2) {
    if (col === 6) col -= 1; // Skip the vertical timing pattern.
    while (true) {
      for (let offset = 0; offset < 2; offset++) {
        const currentCol = col - offset;
        if (fixed[row][currentCol]) continue;
        let bit = 0;
        if (bitIndex < totalBits) {
          bit = (codewords[bitIndex >>> 3] >>> (7 - (bitIndex & 7))) & 1;
          bitIndex += 1;
        }
        modules[row][currentCol] = bit;
      }
      row += direction;
      if (row < 0 || row >= size) {
        row -= direction;
        direction = -direction;
        break;
      }
    }
  }
}

function applyFormat(modules, size, mask) {
  const bits = formatInformation(mask);
  const set = (row, col, dark) => { modules[row][col] = dark ? 1 : 0; };
  const bit = index => ((bits >>> index) & 1) === 1;
  for (let i = 0; i <= 5; i++) set(i, 8, bit(i));
  set(7, 8, bit(6));
  set(8, 8, bit(7));
  set(8, 7, bit(8));
  for (let i = 9; i < 15; i++) set(8, 14 - i, bit(i));
  for (let i = 0; i < 8; i++) set(8, size - 1 - i, bit(i));
  for (let i = 8; i < 15; i++) set(size - 15 + i, 8, bit(i));
  set(size - 8, 8, true);
}

function applyMask(base, mask) {
  const { size, modules, fixed } = base;
  const test = maskTest[mask];
  for (let row = 0; row < size; row++) {
    for (let col = 0; col < size; col++) {
      if (!fixed[row][col] && test(row, col)) modules[row][col] ^= 1;
    }
  }
}

function penalty(modules) {
  const size = modules.length;
  let score = 0;
  let dark = 0;
  // Rule 1: runs of five or more same-color modules in a row or column.
  for (let i = 0; i < size; i++) {
    for (const line of [modules[i], modules.map(row => row[i])]) {
      let run = 1;
      for (let j = 1; j <= size; j++) {
        if (j < size && line[j] === line[j - 1]) {
          run += 1;
        } else {
          if (run >= 5) score += 3 + (run - 5);
          run = 1;
        }
      }
    }
  }
  // Rule 2: blocks of 2x2 same-color modules.
  for (let row = 0; row < size - 1; row++) {
    for (let col = 0; col < size - 1; col++) {
      const value = modules[row][col];
      if (value === modules[row][col + 1] && value === modules[row + 1][col] && value === modules[row + 1][col + 1]) score += 3;
    }
  }
  // Rule 3: finder-like patterns with four light modules on either side.
  const patterns = [[1, 0, 1, 1, 1, 0, 1, 0, 0, 0, 0], [0, 0, 0, 0, 1, 0, 1, 1, 1, 0, 1]];
  for (let i = 0; i < size; i++) {
    for (const line of [modules[i], modules.map(row => row[i])]) {
      for (let start = 0; start <= size - 11; start++) {
        for (const pattern of patterns) {
          if (pattern.every((value, offset) => line[start + offset] === value)) score += 40;
        }
      }
    }
  }
  // Rule 4: balance of dark and light modules.
  for (const row of modules) for (const value of row) dark += value;
  score += Math.floor(Math.abs((dark * 100) / (size * size) - 50) / 5) * 10;
  return score;
}

// Returns the QR matrix for text as rows of 0/1 values, without a quiet zone.
export function qrMatrix(text) {
  const bytes = [...Buffer.from(String(text), 'utf8')];
  const version = chooseVersion(bytes.length);
  const codewords = interleave(encodeData(bytes, version), version);
  const base = baseMatrix(version);
  placeData(base, codewords);
  let best = null;
  for (let mask = 0; mask < 8; mask++) {
    const modules = base.modules.map(row => row.slice());
    const candidate = { ...base, modules };
    applyMask(candidate, mask);
    applyFormat(modules, base.size, mask);
    const score = penalty(modules);
    if (!best || score < best.score) best = { score, modules, mask };
  }
  return { size: base.size, version, mask: best.mask, modules: best.modules };
}
