import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { test } from 'node:test';
import { bodyLimit, readBody } from '../server/read-body.mjs';

test('a body under the limit is returned and an empty body is undefined', async () => {
  const request = new PassThrough();
  request.headers = {};
  const pending = readBody(request, 10);
  request.end('hello');
  assert.equal(await pending, 'hello');

  const empty = new PassThrough();
  empty.headers = {};
  const pendingEmpty = readBody(empty, 10);
  empty.end();
  assert.equal(await pendingEmpty, undefined);
});

test('a declared or streamed body over the limit is refused with 413', async () => {
  const declared = new PassThrough();
  declared.headers = { 'content-length': '100001' };
  await assert.rejects(readBody(declared), error => error.statusCode === 413 && error.message === 'Request too large');

  const streamed = new PassThrough();
  streamed.headers = {};
  const pending = readBody(streamed, 10);
  streamed.write('123456');
  streamed.write('123456');
  await assert.rejects(pending, error => error.statusCode === 413 && error.message === 'Request too large');
});

test('a request stream error is passed on', async () => {
  const request = new PassThrough();
  request.headers = {};
  const pending = readBody(request, bodyLimit);
  request.destroy(new Error('socket failed'));
  await assert.rejects(pending, /socket failed/);
});
