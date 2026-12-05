// Integration tests for the real installed PDF parser. Uses a generated,
// non-personal fixture and no parser mock. Never logs extracted text.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const express = require('express');
const Module = require('module');
const { extractText } = require('../services/fileExtract');

const fixture = path.join(__dirname, 'fixtures', 'parser-smoke.pdf');

test('real PDF fixture is extracted by the installed parser', async () => {
  const buffer = fs.readFileSync(fixture);
  const { kind, text } = await extractText({
    buffer,
    mimetype: 'application/pdf',
    originalname: 'parser-smoke.pdf',
  });
  assert.strictEqual(kind, 'PDF');
  assert.ok(text.length >= 30);
  assert.match(text, /JobSmart/);
});

const session = { id: 's1' };
let db = [];
let captured = {};

function resetRouteState() {
  db = [];
  captured = {};
}

const CV = {
  findOne: (query) => ({
    sort: async () => db.find(cv =>
      String(cv.userId) === String(query.userId) &&
      (!query.status || cv.status === query.status) &&
      (query.active === undefined || cv.active === query.active)
    ) || null,
  }),
  find: (query) => {
    const list = db.filter(cv =>
      String(cv.userId) === String(query.userId) &&
      (!query.status || cv.status === query.status) &&
      (query.active === undefined || cv.active === query.active)
    );
    const chain = {
      select: () => chain,
      sort: async () => list,
      then: (resolve, reject) => Promise.resolve(list).then(resolve, reject),
    };
    return chain;
  },
  updateMany: async () => ({ modifiedCount: 0 }),
  create: async (doc) => {
    const created = {
      _id: 'cv' + (db.length + 1),
      uploadedAt: new Date(),
      createdAt: new Date(),
      ...doc,
      toObject() {
        const { toObject, ...rest } = this;
        return rest;
      },
    };
    db.push(created);
    return created;
  },
};

const origLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === 'mongoose') {
    return {
      startSession: async () => ({
        withTransaction: async (fn) => fn(session),
        endSession: async () => {},
      }),
    };
  }
  if (request === 'jsonwebtoken') {
    return {
      verify: (token) => {
        if (token !== 'good') throw new Error('bad token');
        return { userId: 'u1' };
      },
      sign: () => 'signed',
    };
  }
  if (request === '../models/User') {
    return { findById: () => ({ select: async () => ({ _id: 'u1', name: 'Test' }) }) };
  }
  if (request === '../models/models') {
    return { CV, Application: { find: async () => [] } };
  }
  if (request === '../services/cvStore') {
    return { putFile: async () => 'file1', readFile: async () => Buffer.from('cv'), deleteFile: async () => {} };
  }
  if (request === '../agents/ResumeAgent') {
    return {
      analyze: async (text) => {
        captured.resumeText = text;
        return {
          skills: ['Node.js'], experience: 'junior', education: 'BSc',
          languages: ['French'], jobTitles: ['Developer'], summary: 'Summary',
          atsScore: 70, missingKeywords: [], strengths: [], improvements: [],
        };
      },
    };
  }
  if (request === '../agents/HunterAgent') {
    return {
      search: async (...args) => {
        captured.hunterArgs = args;
        return [];
      },
      scoreMatch: async () => ({ score: 0 }),
    };
  }
  if (request === '../agents/ApplyAgent') return { generateLetter: async () => '' };
  if (request === '../agents/EmailAgent') {
    return { sendApplication: async () => {}, sendWelcome: async () => {} };
  }
  if (request === '../agents/CoachAgent') {
    return { generateCareerPlan: async () => ({}), analyzeApplications: async () => ({}) };
  }
  if (request === '../agents/InterviewAgent') {
    return { generateQuestions: async () => ({}), evaluateAnswer: async () => ({}) };
  }
  return origLoad.apply(this, arguments);
};

const { cvRouter, jobsRouter } = require('../routes/index');

async function withServer(fn) {
  const app = express();
  app.use(express.json());
  app.use('/api/cv', cvRouter);
  app.use('/api/jobs', jobsRouter);
  const server = app.listen(0);
  await new Promise(resolve => server.once('listening', resolve));
  const { port } = server.address();
  try { await fn(`http://127.0.0.1:${port}`); }
  finally { await new Promise(resolve => server.close(resolve)); }
}

test('fresh PDF text reaches the existing analysis and job-matching pipeline', async () => {
  resetRouteState();
  const buffer = fs.readFileSync(fixture);
  await withServer(async (base) => {
    const form = new FormData();
    form.append('cv', new Blob([buffer], { type: 'application/pdf' }), 'parser-smoke.pdf');
    const upload = await fetch(base + '/api/cv/upload', {
      method: 'POST', headers: { Authorization: 'Bearer good' }, body: form,
    });
    assert.strictEqual(upload.status, 200);
    const uploaded = await upload.json();
    assert.ok(captured.resumeText.length >= 30);
    assert.match(captured.resumeText, /JobSmart/);
    assert.strictEqual(uploaded.analysis.skills[0], 'Node.js');

    const search = await fetch(base + '/api/jobs/search', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer good' },
      body: JSON.stringify({ country: 'TN' }),
    });
    assert.strictEqual(search.status, 200);
    assert.deepStrictEqual(captured.hunterArgs[0], ['Developer']);
    assert.strictEqual(captured.hunterArgs[2].skills[0], 'Node.js');
  });
});

test.after(() => { Module._load = origLoad; });