// Health endpoint tests. No DB connection is made: readyState is overridden.
const test = require('node:test');
const assert = require('node:assert');
const mongoose = require('mongoose');
const { app } = require('../server');

function setReadyState(value) {
  Object.defineProperty(mongoose.connection, 'readyState', {
    value, configurable: true, writable: true,
  });
}

async function withServer(fn) {
  const server = app.listen(0);
  await new Promise(r => server.once('listening', r));
  const { port } = server.address();
  try { await fn(`http://127.0.0.1:${port}`); }
  finally { await new Promise(r => server.close(r)); }
}

test('health returns 200 when MongoDB is connected', async () => {
  setReadyState(1);
  await withServer(async (base) => {
    const res = await fetch(base + '/api/health');
    assert.strictEqual(res.status, 200);
    const body = await res.json();
    assert.strictEqual(body.database, 'connected');
    assert.strictEqual(body.status, 'OK');
  });
});

test('health returns 503 when MongoDB is disconnected', async () => {
  setReadyState(0);
  await withServer(async (base) => {
    const res = await fetch(base + '/api/health');
    assert.strictEqual(res.status, 503);
    const body = await res.json();
    assert.strictEqual(body.database, 'disconnected');
    assert.strictEqual(body.status, 'DEGRADED');
    assert.strictEqual(body.error, undefined, 'must not leak internal errors');
  });
});