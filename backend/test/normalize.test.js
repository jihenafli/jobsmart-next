const test = require('node:test');
const assert = require('node:assert');
const {
  normalize, canonicalTitle, titlesEquivalent, skillOverlap,
  parseExperienceYears, educationLevel, parseLanguageRequirement,
} = require('../agents/normalize');

test('normalize strips accents/case/punctuation', () => {
  assert.strictEqual(normalize('  Développeur   Full-Stack! '), 'developpeur full stack');
});

test('canonicalTitle groups FR/EN accounting titles', () => {
  for (const t of ['Assistant Comptable', 'Aide-Comptable', 'Junior Accountant', 'Comptable Junior']) {
    assert.strictEqual(canonicalTitle(t), 'accounting-assistant', t);
  }
});

test('canonicalTitle groups FR/EN web/dev titles', () => {
  assert.strictEqual(canonicalTitle('Développeur Web'), 'web-developer');
  assert.strictEqual(canonicalTitle('Web Developer'), 'web-developer');
  assert.strictEqual(canonicalTitle('Développeur Frontend'), 'frontend-developer');
  assert.strictEqual(canonicalTitle('Frontend Developer'), 'frontend-developer');
  assert.strictEqual(canonicalTitle('Développeur Backend'), 'backend-developer');
  assert.strictEqual(canonicalTitle('Backend Developer'), 'backend-developer');
  assert.strictEqual(canonicalTitle('Développeur Full Stack'), 'fullstack-developer');
  assert.strictEqual(canonicalTitle('Full-Stack Developer'), 'fullstack-developer');
});

test('titlesEquivalent true for synonyms, false for unrelated', () => {
  assert.strictEqual(titlesEquivalent('Assistant Comptable', 'Aide-Comptable'), true);
  assert.strictEqual(titlesEquivalent('Junior Accountant', 'Assistant Comptable'), true);
  assert.strictEqual(titlesEquivalent('Développeur Web', 'Web Developer'), true);
  assert.strictEqual(titlesEquivalent('Développeur Frontend', 'Développeur Backend'), false);
  assert.strictEqual(titlesEquivalent('Comptable', 'Développeur Web'), false);
});

test('skillOverlap matches aliases, ignores unrelated, dedups', () => {
  const r = skillOverlap(['JS', 'React', 'React'], 'We need javascript and react developer.');
  assert.deepStrictEqual(r.matched, ['JS', 'React']);
  assert.strictEqual(r.matched.length, 2);
  const r2 = skillOverlap(['Sage'], 'Looking for a nurse.');
  assert.deepStrictEqual(r2.matched, []);
});

test('parseExperienceYears handles FR/EN', () => {
  assert.strictEqual(parseExperienceYears('sans expérience'), 0);
  assert.strictEqual(parseExperienceYears('moins d\'un an'), 1);
  assert.strictEqual(parseExperienceYears('1 an minimum'), 1);
  assert.strictEqual(parseExperienceYears('2 ans d\'expérience'), 2);
  assert.strictEqual(parseExperienceYears('un an minimum'), 1);
  assert.strictEqual(parseExperienceYears('3+ years'), 3);
  assert.strictEqual(parseExperienceYears('senior'), 5);
  assert.strictEqual(parseExperienceYears('aucune mention'), null);
});

test('educationLevel parses degrees', () => {
  assert.strictEqual(educationLevel('Licence Appliquée en Comptabilité'), 3);
  assert.strictEqual(educationLevel('Master in AI'), 5);
  assert.strictEqual(educationLevel('Doctorat'), 8);
  assert.strictEqual(educationLevel(''), null);
});

test('parseLanguageRequirement detects language + fluency', () => {
  assert.deepStrictEqual(parseLanguageRequirement('Anglais courant requis'), { language: 'english', fluent: true });
  assert.deepStrictEqual(parseLanguageRequirement('French fluent'), { language: 'french', fluent: true });
  assert.strictEqual(parseLanguageRequirement('no language needed'), null);
});

test('parseExperienceYears recognizes zero-requirement phrases', () => {
  for (const p of ['Aucune expérience requise', 'Sans expérience', 'Débutant accepté',
    'Expérience non exigée', 'No experience required', 'Entry level']) {
    assert.strictEqual(parseExperienceYears(p), 0, p);
  }
});

test('canonicalSkill resolves multi-word and alias skills', () => {
  const { canonicalSkill } = require('../agents/normalize');
  assert.strictEqual(canonicalSkill('Factures fournisseurs et clients'), 'factures');
  assert.strictEqual(canonicalSkill('HTML5'), 'html');
  assert.strictEqual(canonicalSkill('Node.js'), 'nodejs');
  assert.strictEqual(canonicalSkill('Express.js'), 'express');
  assert.strictEqual(canonicalSkill('Saisie des écritures'), 'saisie');
  assert.strictEqual(canonicalSkill('UnknownSkill'), null);
});