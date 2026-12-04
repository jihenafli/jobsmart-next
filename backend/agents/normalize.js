// Shared normalization + synonym layer for the matching engine.
// Pure functions, no I/O. Single source of truth for:
//  - text normalization (case / accents / punctuation / whitespace)
//  - skill aliases (FR/EN) and skill overlap
//  - job-title canonicalization (FR/EN) and equivalence
//  - light parsing of experience / education / language requirements
//
// Design: synonyms are data, not code. Add new aliases to the maps below and
// cover them with tests. Unrelated terms are never treated as equivalent.

function normalize(s) {
  return String(s || '')
    .toLowerCase()
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '') // strip accents
    .replace(/[^a-z0-9+#.\s]/g, ' ')                  // keep . + # for c++, c#, node.js
    .replace(/\s+/g, ' ')
    .trim();
}

function containsTerm(haystackNorm, term) {
  const t = normalize(term);
  if (!t) return false;
  return (` ${haystackNorm} `).includes(` ${t} `);
}

// ---------------------------------------------------------------------------
// Skills
// ---------------------------------------------------------------------------

// Canonical skill -> related terms / synonyms (matched as whole words).
const SKILL_SYNONYMS = {
  javascript: ['js', 'ecmascript', 'es6'],
  typescript: ['ts'],
  nodejs: ['node', 'node.js', 'nodejs', 'node js'],
  react: ['react', 'react.js', 'reactjs', 'react js'],
  reactnative: ['react native', 'react-native'],
  nextjs: ['next', 'next.js', 'nextjs'],
  vue: ['vue', 'vue.js', 'vuejs'],
  angular: ['angular', 'angularjs', 'angular.js'],
  express: ['express', 'express.js', 'expressjs'],
  nestjs: ['nest', 'nestjs', 'nest.js'],
  python: ['python', 'py'],
  django: ['django'],
  flask: ['flask'],
  java: ['java'],
  spring: ['spring', 'spring boot', 'springboot'],
  csharp: ['c#', 'c sharp', '.net', 'dotnet', 'asp.net'],
  php: ['php'],
  laravel: ['laravel'],
  ruby: ['ruby', 'rails', 'ruby on rails'],
  go: ['golang', 'go lang', 'go'],
  rust: ['rust'],
  cpp: ['c++', 'cpp'],
  sql: ['sql'],
  mysql: ['mysql'],
  postgresql: ['postgresql', 'postgres', 'psql'],
  mongodb: ['mongodb', 'mongo', 'mongo db'],
  redis: ['redis'],
  graphql: ['graphql'],
  rest: ['rest', 'restful', 'rest api', 'rest apis'],
  docker: ['docker'],
  kubernetes: ['kubernetes', 'k8s'],
  aws: ['aws', 'amazon web services'],
  azure: ['azure'],
  gcp: ['gcp', 'google cloud'],
  git: ['git', 'github', 'gitlab'],
  ci: ['ci/cd', 'cicd', 'ci cd', 'continuous integration'],
  html: ['html', 'html5'],
  css: ['css', 'css3', 'sass', 'scss', 'tailwind', 'tailwind css'],
  machinelearning: ['machine learning', 'ml'],
  ai: ['ai', 'artificial intelligence'],
  data: ['data', 'analytics', 'big data'],
  pytorch: ['pytorch'],
  tensorflow: ['tensorflow'],
  pandas: ['pandas'],
  numpy: ['numpy'],
  postman: ['postman'],
  // Accounting / office (FR/EN)
  comptabilite: ['comptabilite', 'comptabilite generale', 'general accounting', 'accounting'],
  saisie: ['saisie', 'saisie des ecritures', 'saisie comptable', 'journal entries', 'data entry'],
  rapprochement: ['rapprochement bancaire', 'bank reconciliation', 'reconciliation'],
  factures: ['factures', 'factures fournisseurs', 'factures clients', 'factures fournisseurs et clients', 'invoices', 'supplier invoices', 'customer invoices', 'invoice processing'],
  fiscal: ['declaration fiscale', 'declarations fiscales', 'tax declaration', 'tax', 'fiscal'],
  bilan: ['bilan', 'preparation du bilan', 'balance sheet'],
  tresorerie: ['tresorerie', 'treasury', 'cash flow'],
  excel: ['excel', 'microsoft excel', 'tableur'],
  word: ['word', 'microsoft word'],
  sage: ['sage', 'sage accounting'],
  erp: ['erp', 'sap', 'quickbooks', 'ciel'],
  paie: ['paie', 'payroll'],
};

// Human-readable labels for canonical skills (user-facing output).
const SKILL_LABELS = {
  comptabilite: 'Comptabilité générale', saisie: 'Saisie des écritures',
  rapprochement: 'Rapprochement bancaire', factures: 'Factures fournisseurs et clients',
  fiscal: 'Déclarations fiscales', bilan: 'Préparation du bilan', tresorerie: 'Trésorerie',
  excel: 'Excel', word: 'Word', sage: 'Sage', erp: 'ERP', paie: 'Paie',
  javascript: 'JavaScript', typescript: 'TypeScript', nodejs: 'Node.js', react: 'React',
  html: 'HTML', css: 'CSS', mongodb: 'MongoDB', express: 'Express.js', sql: 'SQL',
  git: 'Git', rest: 'REST API', postman: 'Postman',
};

function skillLabel(key) { return SKILL_LABELS[key] || key; }

// Canonical skill key for a CV/job skill, or null when unknown.
function canonicalSkill(skill) {
  const key = normalize(skill).replace(/\s+/g, '');
  if (!key) return null;
  if (SKILL_SYNONYMS[key]) return key;
  return ALIAS_TO_CANONICAL[key] || null;
}

// Reverse index: any alias -> canonical skill key.
const ALIAS_TO_CANONICAL = {};
for (const [canonical, variants] of Object.entries(SKILL_SYNONYMS)) {
  for (const v of variants) ALIAS_TO_CANONICAL[normalize(v).replace(/\s+/g, '')] = canonical;
}

function skillVariants(skill) {
  const key = normalize(skill).replace(/\s+/g, '');
  const canonical = SKILL_SYNONYMS[key] ? key : ALIAS_TO_CANONICAL[key];
  if (canonical && SKILL_SYNONYMS[canonical]) {
    // Always include the canonical name itself (some lists omit it, e.g. "js").
    return [canonical, ...SKILL_SYNONYMS[canonical]];
  }
  return [skill];
}

// Returns { matched: [], missing: [] } comparing CV skills to job text.
function skillOverlap(cvSkills, jobText) {
  const hay = normalize(jobText);
  const matched = [];
  const missing = [];
  const seen = new Set();
  for (const sk of (cvSkills || [])) {
    const key = normalize(sk);
    if (!key || seen.has(key)) continue; // duplicate skills never inflate
    seen.add(key);
    const variants = skillVariants(sk);
    if (variants.some(v => containsTerm(hay, v))) matched.push(sk);
    else missing.push(sk);
  }
  return { matched, missing };
}

// All known skills (canonical + aliases) mentioned in a text.
function skillsInText(text) {
  const hay = normalize(text);
  const found = new Set();
  for (const [canonical, variants] of Object.entries(SKILL_SYNONYMS)) {
    if (variants.some(v => containsTerm(hay, v))) found.add(canonical);
  }
  return [...found];
}

// ---------------------------------------------------------------------------
// Job titles
// ---------------------------------------------------------------------------

// Canonical role -> variants (FR/EN). Order matters: specific groups first,
// generic groups last, so "frontend developer" resolves to frontend, not to the
// generic "developer" bucket.
const TITLE_GROUPS = {
  'accounting-assistant': ['assistant comptable', 'aide-comptable', 'aide comptable', 'assistant accountant', 'accounting assistant', 'junior accountant', 'comptable junior', 'assistant comptable debutant', 'debutant comptable'],
  'accountant': ['comptable', 'accountant', 'expert comptable', 'chief accountant', 'gestionnaire comptable', 'senior accountant', 'comptable experimente'],
  'web-developer': ['developpeur web', 'web developer', 'developpeur site web', 'webmaster'],
  'frontend-developer': ['developpeur frontend', 'frontend developer', 'developpeur front-end', 'front-end developer', 'frontend engineer', 'developpeur ui'],
  'backend-developer': ['developpeur backend', 'backend developer', 'developpeur back-end', 'back-end developer', 'backend engineer'],
  'fullstack-developer': ['developpeur full stack', 'full stack developer', 'fullstack developer', 'developpeur full-stack', 'full stack engineer'],
  'software-developer': ['developpeur', 'developer', 'developpeur logiciel', 'software developer', 'software engineer', 'programmeur', 'programmer'],
  'data-scientist': ['data scientist', 'scientifique des donnees', 'data analyst', 'analyste donnees'],
  'devops': ['devops', 'devops engineer', 'ingenieur devops'],
  'qa': ['qa', 'quality assurance', 'testeur', 'tester', 'qa engineer'],
  'designer': ['designer', 'graphiste', 'ux designer', 'ui designer', 'webdesigner'],
  'project-manager': ['chef de projet', 'project manager', 'gestionnaire de projet'],
  'sales': ['commercial', 'sales', 'sales representative'],
  'teacher': ['teacher', 'enseignant', 'professeur', 'formateur'],
  'nurse': ['nurse', 'infirmier', 'infirmiere'],
};

// Canonical role key for a title, or null when unknown.
function canonicalTitle(title) {
  const n = normalize(title);
  if (!n) return null;
  for (const [key, variants] of Object.entries(TITLE_GROUPS)) {
    if (variants.some(v => normalize(v) === n)) return key;
  }
  for (const [key, variants] of Object.entries(TITLE_GROUPS)) {
    if (variants.some(v => containsTerm(n, v))) return key;
  }
  return null;
}

// True when two titles refer to the same canonical role.
function titlesEquivalent(a, b) {
  const ca = canonicalTitle(a);
  const cb = canonicalTitle(b);
  if (ca && cb) return ca === cb;
  return normalize(a) === normalize(b);
}

// ---------------------------------------------------------------------------
// Experience / education / language parsing (best-effort, never invented)
// ---------------------------------------------------------------------------

function parseExperienceYears(text) {
  const n = normalize(text);
  if (!n) return null;
  if (/(sans experience|no experience|debutant|beginner|entry level|jeune diplome|recent graduate|aucune experience|experience non exigee|debutant accepte|no experience required)/.test(n)) return 0;
  if (/(moins d un an|moins d un|less than (a|one) year|under (a|one) year)/.test(n)) return 1;
  // Spelled-out numbers: "un an", "deux ans", "three years"...
  const wordYears = { un: 1, une: 1, deux: 2, trois: 3, quatre: 4, cinq: 5, six: 6, sept: 7, huit: 8, neuf: 9, dix: 10, one: 1, two: 2, three: 3, four: 4, five: 5 };
  const wm = n.match(/\b(un|une|deux|trois|quatre|cinq|six|sept|huit|neuf|dix|one|two|three|four|five)\b\s*\+?\s*(ans?|years?|yrs?)/);
  if (wm) return wordYears[wm[1]];
  // "3+ years", "3 ans", "3 years", "minimum 2 ans"
  const m = n.match(/(\d{1,2})\s*\+?\s*(ans?|years?|yrs?)/);
  if (m) return parseInt(m[1], 10);
  if (/(senior|confirmed|confirme|expert)/.test(n)) return 5;
  if (/(junior|debutant)/.test(n)) return 0;
  return null;
}

// Education level as an ordinal (2=high school, 3=bachelor, 5=master/engineer, 8=doctorate).
function educationLevel(text) {
  const n = normalize(text);
  if (!n) return null;
  if (/(doctorat|phd|doctorate)/.test(n)) return 8;
  if (/(master|ingenieur|engineer|bac\+5|bac 5)/.test(n)) return 5;
  if (/(licence|bachelor|bac\+3|bac 3)/.test(n)) return 3;
  if (/(bac\b|high school|baccalaureat)/.test(n)) return 2;
  return null;
}

// Language requirement mentioned in a job text -> { language, level } | null.
function parseLanguageRequirement(text) {
  const n = normalize(text);
  if (!n) return null;
  const langs = [
    ['english', ['english', 'anglais']],
    ['french', ['french', 'francais']],
    ['german', ['german', 'allemand']],
    ['spanish', ['spanish', 'espagnol']],
    ['arabic', ['arabic', 'arabe']],
  ];
  for (const [lang, terms] of langs) {
    if (terms.some(t => containsTerm(n, t))) {
      const fluent = /(fluent|courant|bilingue|native|bilingual)/.test(n);
      return { language: lang, fluent };
    }
  }
  return null;
}

module.exports = {
  normalize,
  containsTerm,
  SKILL_SYNONYMS,
  TITLE_GROUPS,
  skillVariants,
  skillOverlap,
  skillsInText,
  canonicalSkill,
  skillLabel,
  canonicalTitle,
  titlesEquivalent,
  parseExperienceYears,
  educationLevel,
  parseLanguageRequirement,
};