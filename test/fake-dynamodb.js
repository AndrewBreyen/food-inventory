import { DynamoDBDocumentClient, GetCommand, QueryCommand, TransactWriteCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';

const clone = value => (value === undefined ? undefined : structuredClone(value));
const foodPk = 'HOME#primary';
const keyFor = (pk, sk) => (pk === foodPk ? sk : `${pk}\u0000${sk}`);

export function fakeDb(items = {}, { pageSize } = {}) {
  const store = new Map();
  for (const [key, item] of Object.entries(items)) {
    const value = item || {};
    const pk = value.pk || foodPk;
    const sk = value.sk || key;
    store.set(keyFor(pk, sk), clone({ ...value, pk, sk }));
  }
  const calls = [];
  const transactions = [];
  const failures = [];

  function read(sk, pk = foodPk) {
    return clone(store.get(keyFor(pk, sk)));
  }

  function write(sk, item, pk = foodPk) {
    if (item === undefined) store.delete(keyFor(pk, sk));
    else store.set(keyFor(item.pk || pk, sk), clone(item));
  }

  function applyOperation(operation) {
    const { Put, Delete, Update } = operation;
    if (Put) return write(Put.Item.sk, Put.Item, Put.Item.pk || foodPk);
    if (Delete) return write(Delete.Key.sk, undefined, Delete.Key.pk || foodPk);
    if (!Update) return undefined;
    const pk = Update.Key.pk || foodPk;
    const current = store.get(keyFor(pk, Update.Key.sk)) ?? { ...Update.Key };
    const next = clone(current);
    const names = Update.ExpressionAttributeNames ?? {};
    const values = Update.ExpressionAttributeValues ?? {};
    const field = name => names[name] ?? name;
    const expression = Update.UpdateExpression ?? '';
    const sections = expression.match(/(?:SET|ADD|REMOVE|DELETE)[^]*?(?=\s+(?:SET|ADD|REMOVE|DELETE)\s+|$)/g) ?? [];
    for (const section of sections) {
      const [keyword, ...rest] = section.trim().split(/\s+/);
      const body = rest.join(' ');
      if (keyword === 'SET') {
        for (const assignment of body.split(/,\s*(?![^()]*\))/)) {
          const [left, right] = assignment.split('=').map(part => part.trim());
          const target = field(left);
          const ifNotExists = /^if_not_exists\(([^,]+),\s*(:\w+)\)$/.exec(right);
          if (ifNotExists) {
            if (next[field(ifNotExists[1])] === undefined) next[target] = values[ifNotExists[2]];
          } else {
            next[target] = values[right];
          }
        }
      } else if (keyword === 'ADD') {
        const [left, value] = body.split(/\s+/);
        next[field(left)] = (next[field(left)] ?? 0) + values[value];
      } else if (keyword === 'REMOVE') {
        for (const name of body.split(',').map(part => part.trim())) delete next[field(name)];
      }
    }
    return write(next.sk, next, next.pk || pk);
  }

  const db = {
    store, calls, transactions, failures,
    item: read,
    put(sk, item, pk) { write(sk, item, pk); },
    remove(sk, pk) { write(sk, undefined, pk); },
    failNext(error) { failures.push({ error, when: () => true }); },
    failNextWrite(error) { failures.push({ error, when: command => command instanceof TransactWriteCommand }); },
    failNextQuery(error) { failures.push({ error, when: command => command instanceof QueryCommand }); },
    failNextUpdate(error) { failures.push({ error, when: command => command instanceof UpdateCommand }); },
    async send(command) {
      const index = failures.findIndex(failure => failure.when(command));
      if (index >= 0) throw failures.splice(index, 1)[0].error;
      if (command instanceof GetCommand) {
        calls.push({ kind: 'get', tableName: command.input.TableName, key: command.input.Key.sk, pk: command.input.Key.pk });
        return { Item: read(command.input.Key.sk, command.input.Key.pk) };
      }
      if (command instanceof QueryCommand) {
        const { ExpressionAttributeValues = {}, Limit, ScanIndexForward = true } = command.input;
        const { ':pk': pk = foodPk, ':prefix': prefix, ':start': start, ':end': end } = ExpressionAttributeValues;
        calls.push({ kind: 'query', tableName: command.input.TableName, key: prefix ?? command.input.KeyConditionExpression, pk });
        const after = command.input.ExclusiveStartKey?.sk;
        const matches = [...store.values()]
          .filter(item => item.pk === pk
            && (prefix ? String(item.sk).startsWith(prefix) : true)
            && (start === undefined || (item.sk >= start && item.sk <= end))
            && (after === undefined || item.sk > after))
          .sort((a, b) => (ScanIndexForward ? 1 : -1) * a.sk.localeCompare(b.sk));
        const size = Limit ?? pageSize;
        const items = size ? matches.slice(0, size) : matches;
        return {
          Items: clone(items),
          LastEvaluatedKey: size && matches.length > size ? { pk: items.at(-1).pk, sk: items.at(-1).sk } : undefined,
        };
      }
      if (command instanceof UpdateCommand) {
        calls.push({ kind: 'update', tableName: command.input.TableName, key: command.input.Key.sk, pk: command.input.Key.pk });
        const before = store.get(keyFor(command.input.Key.pk || foodPk, command.input.Key.sk));
        applyOperation({ Update: command.input });
        return { Attributes: read(command.input.Key.sk, command.input.Key.pk) ?? before };
      }
      if (command instanceof TransactWriteCommand) {
        transactions.push(command.input.TransactItems);
        for (const operation of command.input.TransactItems) {
          if (operation.ConditionCheck) continue;
          applyOperation(operation);
        }
        return {};
      }
      throw new Error(`Unsupported command in fake database: ${command.constructor.name}`);
    },
    install(t) {
      t.mock.method(DynamoDBDocumentClient.prototype, 'send', command => db.send(command));
    },
  };
  return db;
}

// Reads the value an update gives a field, whatever placeholder names it used.
export function updateValue(update, field) {
  const names = update.ExpressionAttributeNames || {};
  const expression = update.UpdateExpression || '';
  for (const [placeholder, name] of Object.entries(names)) {
    if (name !== field) continue;
    const match = expression.match(new RegExp(`${placeholder} = (:[A-Za-z0-9]+)`));
    if (match) return update.ExpressionAttributeValues[match[1]];
  }
  return undefined;
}

export function conditionalFailure(reason = 'ConditionalCheckFailed') {
  return Object.assign(new Error('Transaction cancelled'), {
    name: 'TransactionCanceledException',
    CancellationReasons: [{ Code: reason }],
  });
}
