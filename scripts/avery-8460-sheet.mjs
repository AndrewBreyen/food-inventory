// Builds a printable US Letter PDF of QR codes laid out for Avery 8460 labels
// (1" x 2-5/8", 30 labels per sheet, 3 across and 10 down). The file is written
// by hand with PDF vector rectangles and the built-in Helvetica font, so no
// extra packages are needed.
import { qrMatrix } from './label-qr.mjs';

export const avery8460 = {
  pageWidth: 612,
  pageHeight: 792,
  labelWidth: 189, // 2-5/8"
  labelHeight: 72, // 1"
  columns: 3,
  rows: 10,
  marginLeft: 13.5, // 3/16"
  marginTop: 36, // 1/2"
  pitchX: 198, // 2-3/4"
  pitchY: 72,
  perSheet: 30,
};

export const qrLayout = {
  quietZone: 4, // modules
  boxSize: 54, // points, fits between the label top and the code text
  topPadding: 3.5,
  fontSize: 6.5,
  baseline: 7.5,
};

// Helvetica advance widths (per 1000 units) for the characters a label code uses.
const helveticaWidths = { '-': 333, c: 500, f: 278 };
const charWidth = char => helveticaWidths[char] ?? 556;

export function textWidth(text, fontSize = qrLayout.fontSize) {
  let units = 0;
  for (const char of text) units += charWidth(char);
  return (units / 1000) * fontSize;
}

function escapeText(text) {
  return String(text).replace(/[\\()]/g, match => `\\${match}`);
}

function round(value) {
  return Number(value.toFixed(3));
}

// Draws one label. The label box starts at (left, top) measured from the top-left
// of the page, as the printer sees it.
function labelContent(code, left, top) {
  const { pageHeight, labelWidth } = avery8460;
  const bottom = pageHeight - top - avery8460.labelHeight;
  const { size, modules } = qrMatrix(code);
  const module = qrLayout.boxSize / (size + qrLayout.quietZone * 2);
  const total = (size + qrLayout.quietZone * 2) * module;
  const qrLeft = left + (labelWidth - total) / 2;
  const qrTop = top + qrLayout.topPadding;
  const rects = [];
  for (let row = 0; row < size; row++) {
    for (let col = 0; col < size; col++) {
      if (!modules[row][col]) continue;
      const x = qrLeft + (col + qrLayout.quietZone) * module;
      const y = pageHeight - qrTop - (row + qrLayout.quietZone + 1) * module;
      rects.push(`${round(x)} ${round(y)} ${round(module)} ${round(module)} re`);
    }
  }
  const text = escapeText(code);
  const textX = left + (labelWidth - textWidth(code)) / 2;
  return [
    ...rects,
    'f',
    'BT',
    `/F1 ${qrLayout.fontSize} Tf`,
    `1 0 0 1 ${round(textX)} ${round(bottom + qrLayout.baseline)} Tm`,
    `(${text}) Tj`,
    'ET',
  ].join('\n');
}

function pageContent(codes, pageIndex) {
  const { columns, rows, marginLeft, marginTop, pitchX, pitchY, perSheet } = avery8460;
  const parts = ['q', '0 g'];
  codes.forEach((code, index) => {
    const cell = pageIndex * perSheet + index;
    const col = cell % columns;
    const row = Math.floor((cell % perSheet) / columns);
    if (row >= rows) return;
    parts.push(labelContent(code, marginLeft + col * pitchX, marginTop + row * pitchY));
  });
  parts.push('Q');
  return parts.join('\n');
}

// Returns a complete PDF document as a Buffer.
export function buildLabelSheetPdf(codes, { title = 'Pantry label codes' } = {}) {
  const pages = [];
  for (let index = 0; index < codes.length; index += avery8460.perSheet) {
    pages.push(codes.slice(index, index + avery8460.perSheet));
  }
  if (!pages.length) pages.push([]);
  const fontId = 3;
  const pageIds = pages.map((_, index) => 4 + index * 2);
  const objects = [];
  objects[1] = '<< /Type /Catalog /Pages 2 0 R >>';
  objects[2] = `<< /Type /Pages /Kids [${pageIds.map(id => `${id} 0 R`).join(' ')}] /Count ${pages.length} >>`;
  objects[fontId] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>';
  pages.forEach((pageCodes, index) => {
    const pageId = pageIds[index];
    const streamId = pageId + 1;
    const stream = pageContent(pageCodes, index);
    objects[pageId] = `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${avery8460.pageWidth} ${avery8460.pageHeight}] /Resources << /Font << /F1 ${fontId} 0 R >> >> /Contents ${streamId} 0 R >>`;
    objects[streamId] = `<< /Length ${Buffer.byteLength(stream, 'latin1')} >>\nstream\n${stream}\nendstream`;
  });
  objects[0] = null;
  const infoId = 4 + pages.length * 2;
  objects[infoId] = `<< /Title (${escapeText(title)}) /Producer (food-inventory code sheet script) >>`;
  const chunks = ['%PDF-1.4\n%\xe2\xe3\xcf\xd3\n'];
  const offsets = [];
  let length = chunks[0].length;
  for (let id = 1; id <= infoId; id++) {
    const body = `${id} 0 obj\n${objects[id]}\nendobj\n`;
    offsets[id] = length;
    chunks.push(body);
    length += body.length;
  }
  const xrefOffset = length;
  let xref = `xref\n0 ${infoId + 1}\n0000000000 65535 f \n`;
  for (let id = 1; id <= infoId; id++) xref += `${String(offsets[id]).padStart(10, '0')} 00000 n \n`;
  const trailer = `trailer\n<< /Size ${infoId + 1} /Root 1 0 R /Info ${infoId} 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  chunks.push(xref, trailer);
  return Buffer.from(chunks.join(''), 'latin1');
}
