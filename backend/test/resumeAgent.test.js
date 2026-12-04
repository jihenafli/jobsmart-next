// ResumeAgent logging regression: operational logs are kept, raw AI content is not.
const test = require('node:test');
const assert = require('node:assert');
const Module = require('module');

const MARKER = 'CV_SECRET_MARKER_DO_NOT_LOG';
const analysis = {
  skills: ['Node.js'], experience: 'junior', education: 'Licence',
  languages: ['French'], jobTitles: ['Developer'],
  summary: `Summary containing ${MARKER}`, atsScore: 70,
  missingKeywords: [], strengths: [], improvements: [],
};

const origLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === 'groq-sdk') {
    return class {
      constructor() {
        this.chat = { completions: { create: async () => ({
          choices: [{ message: { content: JSON.stringify(analysis) } }],
        }) } };
      }
    };
  }
  return origLoad.apply(this, arguments);
};

test('analyze does not log raw AI response content', async () => {
  const logs = [];
  const origLog = console.log;
  const origError = console.error;
  console.log = (...args) => logs.push(args.map(String).join(' '));
  console.error = () => {};
  try {
    const agent = require('../agents/ResumeAgent');
    const result = await agent.analyze(`${'Experience with Node.js. '.repeat(5)}${MARKER}`);
    assert.strictEqual(result.summary, analysis.summary);
    assert.ok(logs.some(l => /analyse CV/.test(l)), 'must keep operational log');
    assert.ok(!logs.some(l => l.includes(MARKER)), 'must not log raw AI content');
  } finally {
    console.log = origLog;
    console.error = origError;
    Module._load = origLoad;
  }
});