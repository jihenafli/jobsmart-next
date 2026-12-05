// CV AI route tests. No DB, no network: auth, models and Groq are replaced via
// Module._load before the router is required.
const test = require('node:test');
const assert = require('node:assert');
const express = require('express');
const Module = require('module');

process.env.JWT_SECRET = 'cv-advanced-test-secret';

const cvDoc = {
  _id: 'cv1', userId: 'u1', status: 'active', active: true, rawText: 'CV text',
  analysis: { atsScore: 60, skills: ['Node.js'] },
};

const cvById = {
  active: cvDoc,
  inactive: { ...cvDoc, _id: 'inactive', active: false },
  failed: { ...cvDoc, _id: 'failed', status: 'failed', active: false },
};

const aiState = { mode: 'malformed' };

const origLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === 'jsonwebtoken') {
    return {
      verify: (token) => { if (token !== 'good') throw new Error('bad token'); return { userId: 'u1' }; },
      sign: () => 'signed',
    };
  }
  if (request === '../models/User') {
    return { findById: () => ({ select: async () => ({ _id: 'u1', name: 'Test' }) }) };
  }
  if (request === '../models/models') {
    return {
      CV: {
        findOne: (q) => {
          if (q && q._id) return Promise.resolve(cvById[q._id] || null);
          return { sort: async () => cvDoc };
        },
        find: () => ({ sort: async () => [cvDoc] }),
        updateMany: async () => ({ modifiedCount: 0 }),
        findByIdAndUpdate: async () => ({}),
      },
    };
  }
  if (request === 'groq-sdk') {
    return class {
      constructor() {
        this.chat = { completions: { create: async (opts) => {
          aiState.lastMessages = opts?.messages;
          if (aiState.mode === 'provider') throw new Error('provider down');
          const content = aiState.mode === 'malformed' ? 'not json' : '{"atsScore":90}';
          return { choices: [{ message: { content } }] };
        } } };
      }
    };
  }
  return origLoad.apply(this, arguments);
};

const cvRouter = require('../routes/cv-advanced');

async function withServer(fn) {
  const app = express();
  app.use(express.json());
  app.use('/api/cv', cvRouter);
  const server = app.listen(0);
  await new Promise(r => server.once('listening', r));
  const { port } = server.address();
  try { await fn(`http://127.0.0.1:${port}`); }
  finally { await new Promise(r => server.close(r)); }
}

async function post(base, path, body) {
  return fetch(base + path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer good' },
    body: JSON.stringify(body || {}),
  });
}

test('scan returns 502 AI_RESPONSE_INVALID on malformed AI output', async () => {
  aiState.mode = 'malformed';
  await withServer(async (base) => {
    const res = await post(base, '/api/cv/scan', {});
    assert.strictEqual(res.status, 502);
    const body = await res.json();
    assert.strictEqual(body.code, 'AI_RESPONSE_INVALID');
    assert.strictEqual(body.atsScore, undefined, 'must not fabricate an ATS score');
    assert.strictEqual(body.strengths, undefined, 'must not fabricate strengths');
  });
});

test('scan returns 502 AI_PROVIDER_ERROR when the provider fails', async () => {
  aiState.mode = 'provider';
  await withServer(async (base) => {
    const res = await post(base, '/api/cv/scan', {});
    assert.strictEqual(res.status, 502);
    const body = await res.json();
    assert.strictEqual(body.code, 'AI_PROVIDER_ERROR');
    assert.strictEqual(body.atsScore, undefined);
  });
  aiState.mode = 'malformed';
});

test('scan-with-job returns 502 on malformed AI output', async () => {
  aiState.mode = 'malformed';
  await withServer(async (base) => {
    const res = await post(base, '/api/cv/scan-with-job', { jobTitle: 'Dev', jobDescription: 'x' });
    assert.strictEqual(res.status, 502);
    const body = await res.json();
    assert.strictEqual(body.code, 'AI_RESPONSE_INVALID');
    assert.strictEqual(body.matchingScore, undefined, 'must not fabricate a matching score');
  });
});

test('optimize returns 502 on malformed AI output', async () => {
  aiState.mode = 'malformed';
  await withServer(async (base) => {
    const res = await post(base, '/api/cv/optimize', { jobTitle: 'Dev' });
    assert.strictEqual(res.status, 502);
    const body = await res.json();
    assert.strictEqual(body.code, 'AI_RESPONSE_INVALID');
    assert.strictEqual(body.afterScore, undefined, 'must not fabricate an optimized score');
  });
});

test('scan succeeds with valid AI JSON', async () => {
  aiState.mode = 'valid';
  await withServer(async (base) => {
    const res = await post(base, '/api/cv/scan', {});
    assert.strictEqual(res.status, 200);
    const body = await res.json();
    assert.strictEqual(body.atsScore, 90);
  });
  aiState.mode = 'malformed';
});

test('no CV generation route is exposed', async () => {
  await withServer(async (base) => {
    const res = await post(base, '/api/cv/generate', { prompt: 'x'.repeat(30) });
    assert.strictEqual(res.status, 404);
  });
});

test('chat accepts question + history and returns answer', async () => {
  aiState.mode = 'valid'; aiState.lastMessages = null;
  await withServer(async (base) => {
    const res = await post(base, '/api/cv/chat', {
      question: 'How do I improve my CV?',
      cvId: null,
      history: [{ role: 'user', content: 'Earlier question' }],
    });
    assert.strictEqual(res.status, 200);
    const body = await res.json();
    assert.ok(body.answer, 'must return an answer');
    assert.strictEqual(aiState.lastMessages[0].role, 'system');
    assert.ok(aiState.lastMessages.some(m => m.content === 'Earlier question'));
    assert.ok(aiState.lastMessages.some(m => m.content === 'How do I improve my CV?'));
  });
  aiState.mode = 'malformed';
});

test('chat rejects a missing question', async () => {
  await withServer(async (base) => {
    const res = await post(base, '/api/cv/chat', { history: [] });
    assert.strictEqual(res.status, 400);
    const body = await res.json();
    assert.match(body.error, /Question manquante/);
    assert.strictEqual(body.answer, undefined);
  });
});

test('chat provider failure returns an error and no answer', async () => {
  aiState.mode = 'provider';
  await withServer(async (base) => {
    const res = await post(base, '/api/cv/chat', { question: 'Q' });
    assert.strictEqual(res.status, 500);
    const body = await res.json();
    assert.match(body.error, /provider down/);
    assert.strictEqual(body.answer, undefined, 'must not fabricate an answer');
  });
  aiState.mode = 'malformed';
});

test('cvId access requires an active, usable, owned CV', async () => {
  aiState.mode = 'malformed';
  await withServer(async (base) => {
    const active = await post(base, '/api/cv/scan', { cvId: 'active' });
    assert.strictEqual(active.status, 502, 'active owned CV must reach the AI path');

    const inactive = await post(base, '/api/cv/scan', { cvId: 'inactive' });
    assert.strictEqual(inactive.status, 409);
    assert.strictEqual((await inactive.json()).code, 'CV_NOT_READY');

    const failed = await post(base, '/api/cv/scan', { cvId: 'failed' });
    assert.strictEqual(failed.status, 409);
    assert.strictEqual((await failed.json()).code, 'CV_NOT_READY');

    const foreign = await post(base, '/api/cv/scan', { cvId: 'foreign' });
    assert.strictEqual(foreign.status, 404, 'foreign CV must be hidden');
  });
});

test.after(() => { Module._load = origLoad; });