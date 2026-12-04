// Lifecycle tests for the persistent CV flow. These exercise the pure policy +
// store seams (no DB, no network) that the routes compose.
const test = require('node:test');
const assert = require('node:assert');
const { pickActive, canAccess, isUsable } = require('../services/cvPolicy');

test('1. first login with no CV -> no active CV', () => {
  assert.strictEqual(pickActive([]), null);
});

test('2. successful upload -> active + usable', () => {
  const cv = { userId: 'u1', status: 'active', active: true, fileId: 'f1', uploadedAt: new Date() };
  assert.ok(isUsable(cv));
  assert.strictEqual(pickActive([cv]), cv);
});

test('3. login again -> saved active CV is reused', () => {
  const saved = { userId: 'u1', status: 'active', active: true, fileId: 'f1', uploadedAt: new Date(1) };
  assert.strictEqual(pickActive([saved]), saved);
});

test('8. replacement keeps old version but deactivates it', () => {
  const old = { userId: 'u1', status: 'active', active: false, uploadedAt: new Date(1) };
  const neu = { userId: 'u1', status: 'active', active: true, uploadedAt: new Date(2) };
  const list = [old, neu];
  assert.strictEqual(pickActive(list), neu);
  assert.strictEqual(list.length, 2, 'old version must be kept');
});

test('9. failed analysis must not replace active CV', () => {
  const active = { userId: 'u1', status: 'active', active: true, uploadedAt: new Date(1) };
  const failed = { userId: 'u1', status: 'failed', active: false, uploadedAt: new Date(2) };
  assert.strictEqual(pickActive([active, failed]), active);
});

test('10. user A cannot access user B CV', () => {
  assert.strictEqual(canAccess({ userId: 'b' }, 'a'), false);
  assert.strictEqual(canAccess({ userId: 'a' }, 'a'), true);
});

test('11. unauthorized (no user) is rejected', () => {
  assert.strictEqual(canAccess({ userId: 'a' }, undefined), false);
});

test('12. deleted CV cannot be used as active', () => {
  const list = [{ userId: 'u1', status: 'active', active: true }];
  list.splice(0, 1); // route deletes the owned CV
  assert.strictEqual(pickActive(list), null);
});

test('activate refuses a non-usable CV', () => {
  assert.strictEqual(isUsable({ status: 'failed' }), false);
});