// CV delete tests: metadata is removed only after GridFS deletion succeeds.
const test = require('node:test');
const assert = require('node:assert');
const express = require('express');
const Module = require('module');

process.env.JWT_SECRET = 'cv-delete-test-secret';

const state = { fail: false, deleted: false };
const cvDoc = {
  _id: 'cv1', userId: 'u1', fileId: 'f1',
  deleteOne: async () => { state.deleted = true; },
};

const origLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === 'jsonwebtoken') {
    return {
      verify: (token) => { if (token !== 'good') throw new Error('bad'); return { userId: 'u1' }; },
      sign: () => 'signed',
    };
  }
  if (request === '../models/User') {
    return { findById: () => ({ select: async () => ({ _id: 'u1', name: 'Test' }) }) };
  }
  if (request === '../models/models') {
    return { CV: { findOne: async () => cvDoc }, Application: {} };
  }
  if (request === '../services/cvStore') {
    return { deleteFile: async () => { if (state.fail) throw new Error('gridfs down'); } };
  }
  if (request === '../agents/ResumeAgent') return { analyze: async () => ({}) };
  if (request === '../agents/HunterAgent') return { search: async () => [], scoreMatch: async () => ({}) };
  if (request === '../agents/ApplyAgent') return { generateLetter: async () => '' };
  if (request === '../agents/EmailAgent') return { sendApplication: async () => {}, sendWelcome: async () => {} };
  if (request === '../agents/CoachAgent') return { generateCareerPlan: async () => ({}), analyzeApplications: async () => ({}) };
  if (request === '../agents/InterviewAgent') return { generateQuestions: async () => ({}), evaluateAnswer: async () => ({}) };
  return origLoad.apply(this, arguments);
};

const { cvRouter } = require('../routes/index');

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

test('delete removes GridFS file then metadata', async () => {
  state.fail = false; state.deleted = false;
  await withServer(async (base) => {
    const res = await fetch(base + '/api/cv/cv1', {
      method: 'DELETE', headers: { Authorization: 'Bearer good' },
    });
    assert.strictEqual(res.status, 200);
    assert.strictEqual(state.deleted, true);
  });
});

test('delete keeps metadata when GridFS deletion fails', async () => {
  state.fail = true; state.deleted = false;
  await withServer(async (base) => {
    const res = await fetch(base + '/api/cv/cv1', {
      method: 'DELETE', headers: { Authorization: 'Bearer good' },
    });
    assert.strictEqual(res.status, 500);
    const body = await res.json();
    assert.strictEqual(body.code, 'STORAGE_DELETE_FAILED');
    assert.strictEqual(state.deleted, false, 'metadata must not be deleted');
  });
  state.fail = false;
});

test.after(() => { Module._load = origLoad; });