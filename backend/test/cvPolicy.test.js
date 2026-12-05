const test = require('node:test');
const assert = require('node:assert');
const { pickActive, duplicateActiveIds, canAccess, isUsable, fileTypeOf } = require('../services/cvPolicy');

test('pickActive returns null when no CV', () => {
  assert.strictEqual(pickActive([]), null);
  assert.strictEqual(pickActive(null), null);
});

test('pickActive ignores failed/processing and picks active', () => {
  const failed = { userId: 'u1', status: 'failed', active: false };
  const processing = { userId: 'u1', status: 'processing', active: false };
  const active = { userId: 'u1', status: 'active', active: true, uploadedAt: new Date(2) };
  assert.strictEqual(pickActive([failed, processing, active]), active);
});

test('pickActive picks most recent active version', () => {
  const a = { userId: 'u1', status: 'active', active: true, uploadedAt: new Date(1) };
  const b = { userId: 'u1', status: 'active', active: true, uploadedAt: new Date(2) };
  assert.strictEqual(pickActive([a, b]), b);
});

test('duplicateActiveIds keeps only the selected active CV', () => {
  const keep = { _id: 'new', status: 'active', active: true, uploadedAt: new Date(2) };
  const old = { _id: 'old', status: 'active', active: true, uploadedAt: new Date(1) };
  assert.deepStrictEqual(duplicateActiveIds([keep, old], keep), ['old']);
  assert.deepStrictEqual(duplicateActiveIds([keep], keep), []);
});

test('canAccess enforces ownership', () => {
  assert.strictEqual(canAccess({ userId: 'a' }, 'a'), true);
  assert.strictEqual(canAccess({ userId: 'b' }, 'a'), false);
  assert.strictEqual(canAccess(null, 'a'), false);
});

test('isUsable only for successfully processed CV', () => {
  assert.strictEqual(isUsable({ status: 'active' }), true);
  assert.strictEqual(isUsable({ status: 'failed' }), false);
  assert.strictEqual(isUsable({ status: 'processing' }), false);
});

test('fileTypeOf maps extensions', () => {
  assert.strictEqual(fileTypeOf('cv.pdf'), 'pdf');
  assert.strictEqual(fileTypeOf('CV.DOCX'), 'docx');
  assert.strictEqual(fileTypeOf('cv.txt'), '');
});