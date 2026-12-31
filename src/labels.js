// Printed label codes come from the Avery 8460 sheet. A new code is four
// letters or digits, a hyphen, and four more, like K7M2-9QXA. It is easy to
// type by hand. A code is an alias for one item, so a scan adds or removes it.
// UUID codes from the first version of the sheet still work.
export const labelAlphabet = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
const shortPattern = new RegExp(`^[${labelAlphabet}]{4}-[${labelAlphabet}]{4}$`);
const shortChars = new RegExp(`^[${labelAlphabet}]{8}$`);
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

// Returns the stored code, or null when the text is not a label code.
// With typed: true, a code typed as 8 characters gets its hyphen added and
// lowercase letters become uppercase.
export function normalizeLabelCode(value, { typed = false } = {}) {
  if (typeof value !== 'string') return null;
  const text = value.replace(/\s/g, '');
  const upper = text.toUpperCase();
  const fixed = typed && shortChars.test(upper) ? `${upper.slice(0, 4)}-${upper.slice(4)}` : upper;
  if (shortPattern.test(fixed)) return fixed;
  const lower = text.toLowerCase();
  return uuidPattern.test(lower) ? lower : null;
}

export const isLabelCode = value => normalizeLabelCode(value) !== null;

export const labelKey = code => `LABEL#${code}`;
// True for a short label code (K7M2-9QXA) or a UUID label code.
export const labelCodePattern = new RegExp(`^(?:[${labelAlphabet}]{4}-[${labelAlphabet}]{4}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$`);
