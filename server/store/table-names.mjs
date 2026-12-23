// Every inventory record lives in one DynamoDB table.
export function resolveTable(env = process.env) {
  return String(env.INVENTORY_TABLE_NAME || '').trim();
}
