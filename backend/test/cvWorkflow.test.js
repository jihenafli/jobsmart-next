// Route-level workflow tests: first login, upload, returning user, job search,
// replacement and duplicate-active repair. No DB, no network, no real CV data.
const test = require('node:test');
const assert = require('node:assert');
const express = require('express');
const Module = require('module');

process.env.JWT_SECRET = 'cv-workflow-test-secret';

const session = { id: 's1' };
let db = [];
let cvSeq = 0;
let fileSeq = 0;
let hunterCalls = [];
let uploadAnalysis = null;
let createError = null;

function reset() {
  db = [];
  cvSeq = 0;
  fileSeq = 0;
  hunterCalls = [];
  uploadAnalysis = null;
  createError = null;
}

function matches(cv, query) {
  if (query.userId && String(cv.userId) !== String(query.userId)) return false;
  if (query.status && cv.status !== query.status) return false;
  if (query.active !== undefined && cv.active !== query.active) return false;
  if (query._id) {
    if (query._id.$in) return query._id.$in.map(String).includes(String(cv._id));
    return String(cv._id) === String(query._id);
  }
  return true;
}

function makeDoc(doc) {
  cvSeq += 1;
  const created = {
    _id: 'cv' + cvSeq,
    uploadedAt: new Date(cvSeq),
    createdAt: new Date(cvSeq),
    ...doc,
    toObject() {
      const { toObject, ...rest } = this;
      return rest;
    },
  };
  db.push(created);
  return created;
}

const CV = {
  findOne: (query) => ({
    sort: async () => db.find(cv => matches(cv, query)) || null,
  }),
  find: (query) => {
    const list = db.filter(cv => matches(cv, query))
      .sort((a, b) => new Date(b.uploadedAt || b.createdAt || 0) - new Date(a.uploadedAt || a.createdAt || 0));
    const chain = {
      select: () => chain,
      sort: async () => list,
      then: (resolve, reject) => Promise.resolve(list).then(resolve, reject),
    };
    return chain;
  },
  updateMany: async (query, update) => {
    let modifiedCount = 0;
    for (const cv of db) {
      if (matches(cv, query)) {
        Object.assign(cv, update);
        modifiedCount += 1;
      }
    }
    return { modifiedCount };
  },
  create: async (doc) => {
    if (createError) throw createError;
    return makeDoc(doc);
  },
  findByIdAndUpdate: async (id, update) => {
    const cv = db.find(item => String(item._id) === String(id));
    if (cv) Object.assign(cv, update);
    return cv;
  },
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
      verify: (token) => {
        if (token !== 'good' && token !== 'good2') throw new Error('bad token');
        return { userId: token === 'good2' ? 'u2' : 'u1' };
      },
      sign: () => 'signed',
    };
  }
  if (request === '../models/User') {
    return {
      findById: (id) => ({
        select: async () => ({ _id: id, name: 'Test', email: 'test@example.com' }),
      }),
    };
  }
  if (request === '../models/models') {
    return { CV, Application: { find: async () => [] } };
  }
  if (request === '../services/cvStore') {
    return {
      putFile: async () => 'file' + (++fileSeq),
      readFile: async () => Buffer.from('cv'),
      deleteFile: async () => {},
    };
  }
  if (request === '../services/fileExtract') {
    return {
      extractText: async () => ({ text: 'Experience with Node.js and React. '.repeat(5) }),
      ExtractError: class ExtractError extends Error {},
      MIME: {
        PDF: 'application/pdf',
        DOCX: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        OCTET: 'application/octet-stream',
      },
      MAX_SIZE_BYTES: 20 * 1024 * 1024,
    };
  }
  if (request === '../agents/ResumeAgent') {
    return {
      analyze: async () => uploadAnalysis || {
        skills: ['Node.js'], experience: 'junior', education: 'BSc',
        languages: ['French'], jobTitles: ['Developer'], summary: 'Summary',
        atsScore: 70, missingKeywords: [], strengths: [], improvements: [],
      },
    };
  }
  if (request === '../agents/HunterAgent') {
    return {
      search: async (...args) => {
        hunterCalls.push(args);
        return [{ title: 'Dev', company: 'X' }];
      },
      scoreMatch: async () => ({ score: 80 }),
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

function uploadForm(name = 'cv.pdf') {
  const form = new FormData();
  form.append('cv', new Blob([Buffer.from('pdf-bytes')], { type: 'application/pdf' }), name);
  return form;
}

test('first login with no CV requires upload and blocks job search', async () => {
  reset();
  await withServer(async (base) => {
    const mine = await fetch(base + '/api/cv/my', { headers: { Authorization: 'Bearer good' } });
    assert.strictEqual(mine.status, 409);
    assert.strictEqual((await mine.json()).code, 'CV_REQUIRED');

    const search = await fetch(base + '/api/jobs/search', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer good' },
      body: JSON.stringify({ country: 'TN' }),
    });
    assert.strictEqual(search.status, 409);
    assert.strictEqual(hunterCalls.length, 0);
  });
});

test('upload extracts, saves and activates the CV; job search uses it', async () => {
  reset();
  uploadAnalysis = {
    skills: ['Node.js', 'React'], experience: 'junior', education: 'BSc',
    languages: ['French'], jobTitles: ['Full-stack Developer'], summary: 'Summary',
    atsScore: 72, missingKeywords: [], strengths: [], improvements: [],
  };
  await withServer(async (base) => {
    const upload = await fetch(base + '/api/cv/upload', {
      method: 'POST', headers: { Authorization: 'Bearer good' }, body: uploadForm(),
    });
    assert.strictEqual(upload.status, 200);
    const uploaded = await upload.json();
    assert.ok(uploaded.cvId);
    assert.strictEqual(uploaded.originalName, 'cv.pdf');
    assert.strictEqual(uploaded.analysis.skills[0], 'Node.js');

    const mine = await fetch(base + '/api/cv/my', { headers: { Authorization: 'Bearer good' } });
    assert.strictEqual(mine.status, 200);
    assert.strictEqual((await mine.json())._id, uploaded.cvId);

    const search = await fetch(base + '/api/jobs/search', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer good' },
      body: JSON.stringify({ country: 'TN' }),
    });
    assert.strictEqual(search.status, 200);
    assert.deepStrictEqual(hunterCalls[0][0], ['Full-stack Developer']);
    assert.strictEqual(hunterCalls[0][2].skills[0], 'Node.js');
  });
});

test('returning user loads the saved active CV without uploading again', async () => {
  reset();
  const saved = makeDoc({
    userId: 'u1', originalName: 'saved.pdf', rawText: 'saved text',
    fileType: 'pdf', status: 'active', active: true,
    analysis: { skills: ['SavedSkill'], jobTitles: ['SavedRole'] },
  });
  await withServer(async (base) => {
    const mine = await fetch(base + '/api/cv/my', { headers: { Authorization: 'Bearer good' } });
    assert.strictEqual(mine.status, 200);
    const body = await mine.json();
    assert.strictEqual(body._id, saved._id);
    assert.strictEqual(body.analysis.skills[0], 'SavedSkill');
  });
});

test('new upload replaces the active CV and later agents use new data', async () => {
  reset();
  uploadAnalysis = {
    skills: ['OldSkill'], experience: 'junior', education: 'OldDegree',
    languages: [], jobTitles: ['OldRole'], summary: 'Old summary',
    atsScore: 50, missingKeywords: [], strengths: [], improvements: [],
  };
  await withServer(async (base) => {
    const first = await fetch(base + '/api/cv/upload', {
      method: 'POST', headers: { Authorization: 'Bearer good' }, body: uploadForm('old.pdf'),
    });
    const firstBody = await first.json();

    uploadAnalysis = {
      skills: ['NewSkill'], experience: 'senior', education: 'NewDegree',
      languages: ['English'], jobTitles: ['NewRole'], summary: 'New summary',
      atsScore: 90, missingKeywords: [], strengths: [], improvements: [],
    };
    const second = await fetch(base + '/api/cv/upload', {
      method: 'POST', headers: { Authorization: 'Bearer good' }, body: uploadForm('new.pdf'),
    });
    const secondBody = await second.json();
    assert.notStrictEqual(secondBody.cvId, firstBody.cvId);

    const old = db.find(cv => String(cv._id) === String(firstBody.cvId));
    const neu = db.find(cv => String(cv._id) === String(secondBody.cvId));
    assert.strictEqual(old.active, false);
    assert.strictEqual(neu.active, true);

    const mine = await fetch(base + '/api/cv/my', { headers: { Authorization: 'Bearer good' } });
    assert.strictEqual((await mine.json())._id, secondBody.cvId);

    hunterCalls = [];
    const search = await fetch(base + '/api/jobs/search', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer good' },
      body: JSON.stringify({ country: 'FR' }),
    });
    assert.strictEqual(search.status, 200);
    assert.deepStrictEqual(hunterCalls[0][0], ['NewRole']);
    assert.strictEqual(hunterCalls[0][2].skills[0], 'NewSkill');
  });
});

test('duplicate active CV records are repaired to one active version', async () => {
  reset();
  const older = makeDoc({
    userId: 'u1', originalName: 'old.pdf', status: 'active', active: true,
    uploadedAt: new Date(1), analysis: { skills: ['Old'] },
  });
  const newer = makeDoc({
    userId: 'u1', originalName: 'new.pdf', status: 'active', active: true,
    uploadedAt: new Date(2), analysis: { skills: ['New'] },
  });
  await withServer(async (base) => {
    const mine = await fetch(base + '/api/cv/my', { headers: { Authorization: 'Bearer good' } });
    assert.strictEqual(mine.status, 200);
    assert.strictEqual((await mine.json())._id, newer._id);
    assert.strictEqual(older.active, false);
    assert.strictEqual(newer.active, true);
  });
});

test('one user cannot read another user active CV', async () => {
  reset();
  makeDoc({
    userId: 'u2', originalName: 'other.pdf', status: 'active', active: true,
    analysis: { skills: ['Other'] },
  });
  await withServer(async (base) => {
    const mine = await fetch(base + '/api/cv/my', { headers: { Authorization: 'Bearer good' } });
    assert.strictEqual(mine.status, 409);
    assert.strictEqual((await mine.json()).code, 'CV_REQUIRED');
  });
});

test.after(() => { Module._load = origLoad; });