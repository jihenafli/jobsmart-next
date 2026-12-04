const test = require('node:test');
const assert = require('node:assert');
const { scoreMatchDeterministic, deterministicScore } = require('../agents/matchScore');

const accountant = {
  skills: ['Comptabilité générale', 'Saisie des écritures', 'Rapprochement bancaire',
    'Factures fournisseurs et clients', 'Déclarations fiscales', 'Préparation du bilan',
    'Trésorerie', 'Excel', 'Word', 'Sage'],
  experience: 'junior',
  education: 'Licence Appliquée en Comptabilité',
  languages: ['Arabic', 'French', 'English'],
  jobTitles: ['Comptable Junior'],
  summary: 'Assistant comptable junior.', atsScore: 70,
  missingKeywords: [], strengths: [], improvements: [],
};

const webDev = {
  skills: ['JavaScript', 'TypeScript', 'React', 'HTML5', 'CSS3', 'Tailwind CSS',
    'Node.js', 'Express.js', 'REST APIs', 'MongoDB', 'SQL', 'Git', 'Postman'],
  experience: 'junior',
  education: 'Licence en Informatique',
  languages: ['French', 'English'],
  jobTitles: ['Développeur Frontend'],
  summary: 'Frontend developer junior.', atsScore: 72,
  missingKeywords: [], strengths: [], improvements: [],
};

const acctJobs = {
  A: { title: 'Aide-comptable', description: "Poste pour jeunes diplômés. Saisie des écritures, factures fournisseurs et clients, rapprochement bancaire, documents fiscaux. Aucune expérience professionnelle requise." },
  B: { title: 'Assistant.e comptable débutant.e', description: 'Rôle comptable junior. Factures, support comptable, connaissances comptables de base.' },
  C: { title: 'Assistant comptable', description: "Diplôme comptabilité/finance requis. Sage requis. Un an d'expérience minimum." },
  D: { title: 'Comptable expérimenté', description: "Au moins 3 ans d'expérience. Responsabilité comptable autonome." },
  E: { title: 'Senior accountant', description: 'Expérience senior substantielle requise.' },
};

const devJobs = {
  juniorFrontend: { title: 'Développeur Frontend junior', description: 'React, JavaScript, HTML5, CSS3, Tailwind CSS.' },
  juniorFullStack: { title: 'Développeur Full Stack', description: 'Node.js, Express.js, MongoDB, React.' },
  react: { title: 'React Developer', description: 'React, TypeScript, JavaScript.' },
  backendNode: { title: 'Développeur Backend Node.js', description: 'Node.js, Express.js, REST APIs, SQL, MongoDB.' },
  seniorFullStack: { title: 'Senior Full Stack Developer', description: 'Node.js, Express.js, MongoDB, React. 5+ years experience required.' },
  accountant: { title: 'Comptable', description: 'Comptabilité générale, factures, rapprochement bancaire.' },
};

function score(cv, job) { return scoreMatchDeterministic(cv, job).score; }

test('accounting: relevant junior jobs are not 0%', () => {
  for (const k of ['A', 'B']) assert.ok(score(accountant, acctJobs[k]) > 0, k);
});

test('accounting: A and B rank above the experienced/senior roles', () => {
  const a = score(accountant, acctJobs.A);
  const b = score(accountant, acctJobs.B);
  const d = score(accountant, acctJobs.D);
  const e = score(accountant, acctJobs.E);
  assert.ok(a >= d && b >= d, 'A,B should beat D');
  assert.ok(e < a, 'senior role must score below the entry role');
  assert.ok(e < 70, 'senior role must not be an excellent match for a junior');
});

test('accounting: D explains the experience gap honestly', () => {
  const r = scoreMatchDeterministic(accountant, acctJobs.D);
  assert.ok(r.experienceAssessment.length > 0);
  assert.ok(r.breakdown.find(b => b.key === 'experience').available === true);
});

test('web dev: relevant dev jobs beat the unrelated accounting job', () => {
  const dev = score(webDev, devJobs.juniorFullStack);
  const acc = score(webDev, devJobs.accountant);
  assert.ok(dev > acc, `dev ${dev} should beat accountant ${acc}`);
  assert.ok(dev > 0);
});

test('web dev: senior role ranks below the junior full-stack role', () => {
  assert.ok(score(webDev, devJobs.seniorFullStack) < score(webDev, devJobs.juniorFullStack));
});

test('scores always within 0..100', () => {
  for (const j of [...Object.values(acctJobs), ...Object.values(devJobs)]) {
    const s = score(accountant, j);
    assert.ok(s >= 0 && s <= 100, `${j.title} -> ${s}`);
  }
});

test('missing optional fields do not crash', () => {
  assert.doesNotThrow(() => scoreMatchDeterministic({}, {}));
  assert.doesNotThrow(() => scoreMatchDeterministic({ skills: [] }, { title: 'X' }));
  assert.doesNotThrow(() => scoreMatchDeterministic(webDev, { title: 'X' }));
});

test('duplicate skills do not inflate the score', () => {
  const a = score({ ...webDev, skills: ['React'] }, devJobs.react);
  const b = score({ ...webDev, skills: ['React', 'React', 'react'] }, devJobs.react);
  assert.strictEqual(a, b);
});

test('required skills weigh more than preferred skills', () => {
  const r = scoreMatchDeterministic(webDev, devJobs.juniorFrontend);
  const req = r.breakdown.find(b => b.key === 'requiredSkills');
  const pref = r.breakdown.find(b => b.key === 'preferredSkills');
  assert.ok(req.weight > pref.weight);
});

test('breakdown points are consistent with the score', () => {
  const r = scoreMatchDeterministic(accountant, acctJobs.A);
  const avail = r.breakdown.filter(b => b.available);
  const totalW = avail.reduce((s, b) => s + b.weight, 0);
  const recomputed = Math.round(avail.reduce((s, b) => s + b.points, 0) / totalW * 100);
  assert.ok(Math.abs(recomputed - r.score) <= 1, `${recomputed} vs ${r.score}`);
});

test('deterministic: same inputs -> same output', () => {
  const a = scoreMatchDeterministic(accountant, acctJobs.C);
  const b = scoreMatchDeterministic(accountant, acctJobs.C);
  assert.deepStrictEqual(a, b);
});

test('explanation matches score band', () => {
  const r = scoreMatchDeterministic(accountant, acctJobs.A);
  if (r.score >= 70) assert.ok(/recommand/i.test(r.recommendation));
});

test('numeric deterministicScore matches the object score', () => {
  assert.strictEqual(deterministicScore(accountant, acctJobs.A), score(accountant, acctJobs.A));
});

test('invariant: no skill is simultaneously matched and missing', () => {
  const jobs = [...Object.values(acctJobs), ...Object.values(devJobs)];
  for (const j of jobs) {
    for (const cv of [accountant, webDev]) {
      const r = scoreMatchDeterministic(cv, j);
      const matched = new Set(r.matchedSkills.map(s => s.toLowerCase()));
      for (const miss of r.missingRequiredSkills) {
        assert.ok(!matched.has(miss.toLowerCase()), `"${miss}" both matched and missing for "${j.title}"`);
      }
    }
  }
});

test('B: factures alias matches; score not artificially low', () => {
  const r = scoreMatchDeterministic(accountant, acctJobs.B);
  assert.ok(r.matchedSkills.some(s => /facture/i.test(s)), JSON.stringify(r.matchedSkills));
  assert.ok(!r.missingRequiredSkills.some(s => /facture/i.test(s)), JSON.stringify(r.missingRequiredSkills));
  assert.ok(r.score >= 40, `B score too low: ${r.score}`);
});

test('F: HTML/CSS/JS/React/Tailwind consistent (matched, not missing)', () => {
  const r = scoreMatchDeterministic(webDev, devJobs.juniorFrontend);
  assert.ok(!r.missingRequiredSkills.some(s => /^(html|css)$/i.test(s)), JSON.stringify(r.missingRequiredSkills));
  assert.ok(r.matchedSkills.length > 0);
});

test('G: Node.js/Express/MongoDB/React consistent (not missing when matched)', () => {
  const r = scoreMatchDeterministic(webDev, devJobs.juniorFullStack);
  assert.ok(!r.missingRequiredSkills.some(s => /^(nodejs|express)$/i.test(s)), JSON.stringify(r.missingRequiredSkills));
});

test('A: no contradictory missing-skill explanation', () => {
  const r = scoreMatchDeterministic(accountant, acctJobs.A);
  const matched = new Set(r.matchedSkills.map(s => s.toLowerCase()));
  for (const miss of r.missingRequiredSkills) assert.ok(!matched.has(miss.toLowerCase()));
});