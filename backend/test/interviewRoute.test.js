// Interview route tests. No DB, no network: auth, models and the AI agent are
// replaced via Module._load before the router is required.
const test = require('node:test');
const assert = require('node:assert');
const express = require('express');
const Module = require('module');

process.env.JWT_SECRET = 'interview-route-test-secret';

const cvDoc = {
  _id: 'cv1', userId: 'u1', status: 'active', active: true,
  analysis: { skills: ['Node.js'], experience: 'mid-level' },
};

const state = { mode: 'success', lastArgs: null };

const interviewAgentMock = {
  generateQuestions: async (...args) => {
    state.lastArgs = args;
    if (state.mode === 'failure') throw new Error('provider down');
    return { questions: [{ id: 1, type: 'technical', question: 'Explain Node.js', hint: 'Event loop', difficulty: 'medium' }] };
  },
  evaluateAnswer: async (...args) => {
    state.lastEvalArgs = args;
    if (state.mode === 'evalFailure') throw new Error('evaluate provider down');
    return { score: 80, feedback: 'Good', strengths: [], improvements: [], betterAnswer: '' };
  },
};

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
        findOne: () => ({ sort: async () => cvDoc }),
        find: () => ({ sort: async () => [cvDoc] }),
        updateMany: async () => ({ modifiedCount: 0 }),
      },
      Application: { find: async () => [] },
    };
  }
  if (request === '../agents/InterviewAgent') return interviewAgentMock;
  if (request === 'groq-sdk') return class { constructor() { this.chat = { completions: { create: async () => ({ choices: [{ message: { content: '{}' } }] }) } }; } };
  return origLoad.apply(this, arguments);
};

const { appRouter } = require('../routes/index');

async function withServer(fn) {
  const app = express();
  app.use(express.json());
  app.use('/api/applications', appRouter);
  const server = app.listen(0);
  await new Promise(r => server.once('listening', r));
  const { port } = server.address();
  try { await fn(`http://127.0.0.1:${port}`); }
  finally { await new Promise(r => server.close(r)); }
}

test('authenticated request succeeds and forwards job + type', async () => {
  state.mode = 'success'; state.lastArgs = null;
  await withServer(async (base) => {
    const res = await fetch(base + '/api/applications/interview/questions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer good' },
      body: JSON.stringify({ job: { title: 'Dev', company: 'X' }, type: 'technical' }),
    });
    assert.strictEqual(res.status, 200);
    const body = await res.json();
    assert.ok(Array.isArray(body.questions) && body.questions.length === 1);
    assert.strictEqual(state.lastArgs[1].title, 'Dev');
    assert.strictEqual(state.lastArgs[2], 'technical');
  });
});

test('unauthenticated request is rejected', async () => {
  await withServer(async (base) => {
    const res = await fetch(base + '/api/applications/interview/questions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ job: { title: 'Dev' }, type: 'technical' }),
    });
    assert.strictEqual(res.status, 401);
    const body = await res.json();
    assert.ok(!body.questions, 'must not return questions without auth');
  });
});

test('provider failure returns an error and no AI questions', async () => {
  state.mode = 'failure';
  await withServer(async (base) => {
    const res = await fetch(base + '/api/applications/interview/questions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer good' },
      body: JSON.stringify({ job: { title: 'Dev' }, type: 'technical' }),
    });
    assert.strictEqual(res.status, 500);
    const body = await res.json();
    assert.match(body.error, /provider down/);
    assert.ok(!body.questions, 'must not fabricate questions on provider failure');
  });
  state.mode = 'success';
});

test('evaluate accepts question + answer and returns the score', async () => {
  state.mode = 'success'; state.lastEvalArgs = null;
  await withServer(async (base) => {
    const res = await fetch(base + '/api/applications/interview/evaluate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer good' },
      body: JSON.stringify({ question: 'Explain Node.js', answer: 'Event loop handles callbacks.' }),
    });
    assert.strictEqual(res.status, 200);
    const body = await res.json();
    assert.strictEqual(body.score, 80);
    assert.strictEqual(state.lastEvalArgs[0], 'Explain Node.js');
    assert.strictEqual(state.lastEvalArgs[1], 'Event loop handles callbacks.');
  });
});

test('evaluate provider failure returns an error and no score', async () => {
  state.mode = 'evalFailure';
  await withServer(async (base) => {
    const res = await fetch(base + '/api/applications/interview/evaluate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer good' },
      body: JSON.stringify({ question: 'Explain Node.js', answer: 'Event loop.' }),
    });
    assert.strictEqual(res.status, 500);
    const body = await res.json();
    assert.match(body.error, /evaluate provider down/);
    assert.strictEqual(body.score, undefined, 'must not fabricate a score');
  });
  state.mode = 'success';
});

test.after(() => { Module._load = origLoad; });