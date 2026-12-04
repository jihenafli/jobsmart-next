// EmailAgent logging regression: recipient address is never logged.
const test = require('node:test');
const assert = require('node:assert');
const Module = require('module');

const RECIPIENT = 'recipient-secret-marker@example.test';
const state = { sent: null };

const origLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === 'nodemailer') {
    return {
      createTransport: () => ({
        verify: async () => {},
        sendMail: async (opts) => {
          state.sent = opts;
          return { messageId: 'id1', accepted: [RECIPIENT], rejected: [] };
        },
      }),
    };
  }
  return origLoad.apply(this, arguments);
};

test('sendApplication does not log the recipient address', async () => {
  const logs = [];
  const origLog = console.log;
  const origError = console.error;
  console.log = (...args) => logs.push(args.map(String).join(' '));
  console.error = () => {};
  try {
    const { sendApplication } = require('../agents/EmailAgent');
    await sendApplication({
      to: RECIPIENT,
      candidateName: 'Test',
      candidateEmail: 'candidate@example.test',
      jobTitle: 'Dev',
      company: 'X',
      coverLetter: 'Letter',
    });
    assert.ok(logs.some(l => /SMTP 465 connecté/.test(l)), 'must keep operational log');
    assert.ok(!logs.some(l => l.includes(RECIPIENT)), 'must not log recipient');
    assert.strictEqual(state.sent.to, RECIPIENT, 'sending behavior must be unchanged');
  } finally {
    console.log = origLog;
    console.error = origError;
    Module._load = origLoad;
  }
});