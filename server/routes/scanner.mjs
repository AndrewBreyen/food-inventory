import { randomUUID } from 'node:crypto';
import { UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { scanLocation, scanLocations } from '../../src/locations.js';
import { legacyAuditId } from '../../src/scan-commands.js';
import { currentScannerMode, db, json, scannerModeKey, tables } from './shared.mjs';
import { commitScan, isConditionalFailure } from './transactions.mjs';

export const scannerModeLabels = new Map([
  ['PANTRY-MODE-ADD', { mode: 'add' }],
  ['PANTRY-MODE-REMOVE', { mode: 'remove' }],
  ['PANTRY-MODE-AUDIT', { mode: 'audit' }],
  ['PANTRY-MODE-EXPIRATION', { mode: 'expiration' }],
  ...scanLocations.map(location => [`PANTRY-MODE-${location.toUpperCase()}`, { mode: 'add', location }]),
]);

export function setScannerMode(write, { mode, location }, receipt) {
  const update = {
    TableName: tables.settings, Key: scannerModeKey,
    UpdateExpression: location ? 'SET #mode = :mode, #location = :location' : 'SET #mode = :mode',
    ExpressionAttributeNames: location ? { '#mode': 'mode', '#location': 'location' } : { '#mode': 'mode' },
    ExpressionAttributeValues: location ? { ':mode': mode, ':location': location } : { ':mode': mode },
  };
  return commitScan(write, receipt, async () => {
    const settings = location ? { mode, location } : await currentScannerMode();
    return { status: 'mode_changed', ...settings };
  }, { Update: update });
}

export async function stopAudit(expectedAuditId) {
  if (typeof expectedAuditId !== 'string') return json(400, { error: 'The current audit ID is required.' });
  const auditId = randomUUID();
  const legacy = expectedAuditId === legacyAuditId;
  try {
    const { Attributes } = await db.send(new UpdateCommand({
      TableName: tables.settings, Key: scannerModeKey,
      UpdateExpression: 'SET #mode = :add, auditId = :next',
      ConditionExpression: `#mode = :audit AND ${legacy ? 'attribute_not_exists(auditId)' : 'auditId = :previous'}`,
      ExpressionAttributeNames: { '#mode': 'mode' },
      ExpressionAttributeValues: { ':add': 'add', ':audit': 'audit', ':next': auditId, ...(!legacy && { ':previous': expectedAuditId }) },
      ReturnValues: 'ALL_NEW',
    }));
    return json(200, { status: 'audit_stopped', mode: 'add', location: scanLocation(Attributes.location), auditId, auditMisses: [], auditScans: [] });
  } catch (error) {
    if (isConditionalFailure(error)) {
      return json(409, { error: 'This audit has already ended or the scanner mode changed.' });
    }
    throw error;
  }
}
