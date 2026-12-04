// Transaction tests for CV activation and upload. A fake session records that
// both state changes run inside the same transaction.
const test = require('node:test');
const assert = require('node:assert');
const express = require('express');
const Module = require('module');

process.env.JWT_SECRET = 'cv-transaction-test-secret';

const calls = { updateMany: [], create: [], findByIdAndUpdate: [] };
const session = { id: 's1' };
let createError = null;

const cvDoc = {
  _id: 'cv1', userId: 'u1', status: 'active', active: false,
  save: async () => {},
};

const fakeMongoose = {
  startSession: async () => ({
    withTransaction: async (fn) => fn(session),
    endSession: async () => {},
  }),
};

const origLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === 'mongoose') return fakeMongoose;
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
    return {
      CV: {
        findOne: async () => cvDoc,
        updateMany: async (...args) => { calls.updateMany.push(args); },
        create: async (...args) => {
          calls.create.push(args);
          if (createError) throw createError;
          return { ...cvDoc, _id: 'cv2', active: true };
        },
        findByIdAndUpdate: async (...args) => { calls.findByIdAndUpdate.push(args); },
      },
      Application: {},
    };
  }
  if (request === '../services/cvStore') {
    return { putFile: async () => 'f1', deleteFile: async () => {} };
  }
  if (request === '../services/fileExtract') {
    return {
      extractText: async () => ({ text: 'Experience with Node.js and React. '.repeat(5) }),
      ExtractError: class ExtractError extends Error {},
      MIME: { PDF: 'application/pdf', DOCX: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', OCTET: 'application/octet-stream' },
      MAX_SIZE_BYTES: 20 * 1024 * 1024,
    };
  }
  if (request === '../agents/ResumeAgent') return { analyze: async () => ({ skills: ['Node.js'] }) };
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

test('activate runs deactivate + activate in one transaction', async () => {
  calls.updateMany = []; calls.findByIdAndUpdate = [];
  await withServer(async (base) => {
    const res = await fetch(base + '/api/cv/cv1/activate', {
      method: 'POST', headers: { Authorization: 'Bearer good' },
    });
    assert.strictEqual(res.status, 200);
    assert.strictEqual(calls.updateMany.length, 1);
    assert.strictEqual(calls.updateMany[0][2].session, session);
    assert.strictEqual(calls.findByIdAndUpdate.length, 1);
    assert.strictEqual(calls.findByIdAndUpdate[0][2].session, session);
  });
});

test('upload runs deactivate + create in one transaction', async () => {
  calls.updateMany = []; calls.create = []; createError = null;
  await withServer(async (base) => {
    const form = new FormData();
    form.append('cv', new Blob([Buffer.from('pdf-bytes')], { type: 'application/pdf' }), 'cv.pdf');
    const res = await fetch(base + '/api/cv/upload', {
      method: 'POST', headers: { Authorization: 'Bearer good' }, body: form,
    });
    assert.strictEqual(res.status, 200);
    assert.strictEqual(calls.updateMany.length, 1);
    assert.strictEqual(calls.updateMany[0][2].session, session);
    assert.strictEqual(calls.create.length, 1);
    assert.strictEqual(calls.create[0][1].session, session);
  });
});

test('upload failure does not report success', async () => {
  calls.create = []; createError = new Error('write failed');
  await withServer(async (base) => {
    const form = new FormData();
    form.append('cv', new Blob([Buffer.from('pdf-bytes')], { type: 'application/pdf' }), 'cv.pdf');
    const res = await fetch(base + '/api/cv/upload', {
      method: 'POST', headers: { Authorization: 'Bearer good' }, body: form,
    });
    assert.strictEqual(res.status, 500);
    assert.strictEqual(calls.create.length, 1);
  });
  createError = null;
});

test.after(() => { Module._load = origLoad; });