// Write operations and conditions described as data, so both drivers can run
// the same route code. The DynamoDB driver turns them into commands; the JSON
// driver applies them to one in-memory map.

// A condition is a plain object. Every field that is set must match.
//   exists: true | false      the record must exist, or must not exist
//   missing: ['auditId']      these fields must be empty
//   revision: '...'           the saved revision must equal this value
//   noRevision: true          the record must have no revision field yet
//   id: '...'                 the saved id must equal this value
//   count: 3                  the saved count must equal this number
//   lastSeenAt: '...'         the saved lastSeenAt must equal this value
//   location: 'Fridge'        the saved location must equal this value
const special = new Set(['exists', 'noRevision', 'missing']);

export function testCondition(record, condition) {
  if (!condition) return true;
  if (!record) return condition.exists === false && Object.keys(condition).every(key => key === 'exists');
  if (condition.exists === false) return false;
  if (condition.noRevision && record.revision !== undefined) return false;
  if (condition.missing?.some(field => record[field] !== undefined)) return false;
  for (const [field, value] of Object.entries(condition)) {
    if (special.has(field)) continue;
    if (record[field] !== value) return false;
  }
  return true;
}

// The condition as a DynamoDB expression. Names and values get their own
// prefixes so an update can use them next to its own names.
export function conditionExpression(condition) {
  if (!condition) return { text: '', names: {}, values: {} };
  const parts = [];
  const names = {};
  const values = {};
  const bind = value => {
    const name = `:c${Object.keys(values).length}`;
    values[name] = value;
    return name;
  };
  if ('exists' in condition) parts.push(condition.exists ? 'attribute_exists(pk)' : 'attribute_not_exists(pk)');
  if (condition.noRevision) parts.push('attribute_not_exists(revision)');
  for (const field of condition.missing || []) {
    const name = `#cMissing${field[0].toUpperCase()}${field.slice(1)}`;
    names[name] = field;
    parts.push(`attribute_not_exists(${name})`);
  }
  for (const [field, value] of Object.entries(condition)) {
    if (special.has(field)) continue;
    const name = `#c${field[0].toUpperCase()}${field.slice(1)}`;
    names[name] = field;
    parts.push(`${name} = ${bind(value)}`);
  }
  return { text: parts.join(' AND '), names, values };
}

// The change as a DynamoDB update expression.
//   set: { field: value }          set a field
//   ifNotExists: { field: value }  set a field only when it is empty
//   add: { field: amount }         add to a number
//   remove: ['field']              delete a field
export function updateExpression(change) {
  const names = {};
  const values = {};
  const sections = [];
  const name = field => {
    const key = `#u${field[0].toUpperCase()}${field.slice(1)}`;
    names[key] = field;
    return key;
  };
  const bind = value => {
    const key = `:u${Object.keys(values).length}`;
    values[key] = value;
    return key;
  };
  const sets = [
    ...Object.entries(change.set || {}).map(([field, value]) => `${name(field)} = ${bind(value)}`),
    ...Object.entries(change.ifNotExists || {}).map(([field, value]) => `${name(field)} = if_not_exists(${name(field)}, ${bind(value)})`),
  ];
  if (sets.length) sections.push(`SET ${sets.join(', ')}`);
  const adds = Object.entries(change.add || {}).map(([field, amount]) => `${name(field)} ${bind(amount)}`);
  if (adds.length) sections.push(`ADD ${adds.join(', ')}`);
  if (change.remove?.length) sections.push(`REMOVE ${change.remove.map(name).join(', ')}`);
  return { text: sections.join(' '), names, values };
}

// The fields an update leaves on the record, used by the JSON driver.
export function applyChange(record, change) {
  const next = { ...(record || {}) };
  for (const [field, value] of Object.entries(change.ifNotExists || {})) {
    if (next[field] === undefined) next[field] = value;
  }
  Object.assign(next, change.set || {});
  for (const [field, amount] of Object.entries(change.add || {})) next[field] = (next[field] || 0) + amount;
  for (const field of change.remove || []) delete next[field];
  return next;
}

// The error both drivers throw when a condition fails inside a write.
export function conditionFailed() {
  return Object.assign(new Error('The condition failed.'), {
    name: 'TransactionCanceledException',
    CancellationReasons: [{ Code: 'ConditionalCheckFailed' }],
  });
}
