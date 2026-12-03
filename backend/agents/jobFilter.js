// Deterministic job filtering layer (P1).
// Pure functions, no I/O. Separated from HunterAgent for testability.
// Does NOT change the public API response shape: it only decides which
// already-normalized job objects are kept, and records internal reasons.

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
  rest: ['rest', 'restful', 'rest api'],
  docker: ['docker'],
  kubernetes: ['kubernetes', 'k8s'],
  aws: ['aws', 'amazon web services'],
  azure: ['azure'],
  gcp: ['gcp', 'google cloud'],
  git: ['git', 'github', 'gitlab'],
  ci: ['ci/cd', 'cicd', 'ci cd', 'continuous integration'],
  html: ['html', 'html5'],
  css: ['css', 'css3', 'sass', 'scss', 'tailwind'],
  machinelearning: ['machine learning', 'ml'],
  ai: ['ai', 'artificial intelligence'],
  data: ['data', 'analytics', 'big data'],
  pytorch: ['pytorch'],
  tensorflow: ['tensorflow'],
  pandas: ['pandas'],
  numpy: ['numpy'],
};

// Occupations that are clearly unrelated to a software/CV-tech profile.
// Only used to REJECT when there is also no concrete skill overlap.
const UNRELATED_OCCUPATIONS = [
  'nurse', 'teacher', 'teaching', 'driver', 'delivery', 'courier',
  'sales', 'marketing', 'accountant', 'accounting', 'chef', 'cook',
  'waiter', 'waitress', 'barista', 'cashier', 'receptionist',
  'security guard', 'mechanic', 'electrician', 'plumber', 'carpenter',
  'lawyer', 'doctor', 'dentist', 'pharmacist', 'therapist', 'nursing',
  'hairdresser', 'cleaner', 'janitor', 'warehouse', 'factory',
  'construction', 'mining', 'agriculture', 'farming', 'retail',
  'catering', 'hospitality', 'tourism', 'real estate', 'insurance',
  'telemarketing', 'call center', 'customer service', 'data entry',
  'clerk', 'secretary', 'reception', 'recruiter', 'payroll',
];

// Seniority markers.
const SENIOR_MARKERS = ['senior', 'sr.', 'sr ', 'lead', 'principal', 'manager', 'head of', 'director', 'architect', 'staff engineer'];
const JUNIOR_MARKERS = ['junior', 'jr.', 'jr ', 'entry', 'graduate', 'grad ', 'intern', 'internship', 'stage', 'apprentice', 'trainee', 'no experience', '0-2 years', '0 to 2'];
const INTERN_MARKERS = ['intern', 'internship', 'stage', 'apprentice', 'trainee'];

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
  // whole-word-ish match with boundary padding
  return (` ${haystackNorm} `).includes(` ${t} `);
}

function skillVariants(skill) {
  const key = normalize(skill).replace(/\s+/g, '');
  const base = SKILL_SYNONYMS[key] || [skill];
  return base;
}

// Returns { matched: [], missing: [] } comparing CV skills to job text.
function skillOverlap(cvSkills, jobText) {
  const hay = normalize(jobText);
  const matched = [];
  const missing = [];
  for (const sk of (cvSkills || [])) {
    const variants = skillVariants(sk);
    if (variants.some(v => containsTerm(hay, v))) matched.push(sk);
    else missing.push(sk);
  }
  return { matched, missing };
}

function detectSeniority(text) {
  const n = normalize(text);
  // Require a seniority marker to be tied to a role/opening, not a generic noun
  // phrase like "senior team" / "senior management" (which is not a senior role).
  const seniorRole = SENIOR_MARKERS.some(m => containsTerm(n, m)) &&
    !/senior\s+(team|management|staff|leadership|group|department)/.test(n) &&
    !/our\s+senior\s+/.test(n);
  if (seniorRole) return 'senior';
  if (JUNIOR_MARKERS.some(m => containsTerm(n, m))) return 'junior';
  return 'mid';
}

function isInternship(text) {
  const n = normalize(text);
  return INTERN_MARKERS.some(m => containsTerm(n, m));
}

function candidateLevel(cvAnalysis) {
  const exp = normalize(cvAnalysis && cvAnalysis.experience);
  if (exp.includes('senior')) return 'senior';
  if (exp.includes('junior') || exp.includes('entry') || exp.includes('grad')) return 'junior';
  return 'mid';
}

function titleMatchesCvTitle(jobTitle, cvJobTitles) {
  const jt = normalize(jobTitle);
  return (cvJobTitles || []).some(t => {
    const ct = normalize(t);
    return ct && (jt.includes(ct) || ct.includes(jt));
  });
}

// Core decision for a single normalized job.
// Returns { keep: boolean, reason: string }.
function evaluateJob(job, cvAnalysis) {
  const cvSkills = (cvAnalysis && cvAnalysis.skills) || [];
  const cvJobTitles = (cvAnalysis && cvAnalysis.jobTitles) || [];
  const candLevel = candidateLevel(cvAnalysis);

  const title = job.title || '';
  const text = `${title} ${job.description || ''}`;
  const { matched } = skillOverlap(cvSkills, text);
  const hasConcreteSkill = matched.length > 0;
  const titleAligned = titleMatchesCvTitle(title, cvJobTitles);

  const nText = normalize(text);
  const unrelatedHit = UNRELATED_OCCUPATIONS.find(o => containsTerm(nText, o));
  const jobSeniority = detectSeniority(text);
  const internship = isInternship(text);

  // No data to judge skills -> accept safely (avoid false negatives).
  if (cvSkills.length === 0 && cvJobTitles.length === 0) {
    return { keep: true, reason: 'insufficient-candidate-skill-data' };
  }

  // 1) Clearly unrelated occupation AND no concrete skill/title alignment -> reject.
  if (unrelatedHit && !hasConcreteSkill && !titleAligned) {
    return { keep: false, reason: `unrelated-occupation:${unrelatedHit}` };
  }

  // 2) Seniority mismatch: senior/lead/manager role for a junior candidate,
  //    unless the posting itself is junior/entry friendly.
  const juniorFriendly = jobSeniority === 'junior' || internship;
  if (candLevel === 'junior' && jobSeniority === 'senior' && !juniorFriendly) {
    return { keep: false, reason: 'senior-role-for-junior-candidate' };
  }

  // 3) Internship evaluated against experience: a senior candidate is not a fit
  //    for an internship, but juniors/students are not auto-rejected.
  if (internship && candLevel === 'senior') {
    return { keep: false, reason: 'internship-for-senior-candidate' };
  }

  const hasDescription = String(job.description || '').trim().length > 0;

  // 4) Generic-word guard: a tech-sounding title with NO concrete skill overlap
  //    and no CV-title alignment is not accepted on generic words alone.
  //    Exception: a recognized technical title with a MISSING description has no
  //    evidence to judge on, so it is accepted to avoid false negatives.
  const genericTech = ['developer', 'engineer', 'software', 'programmer'].some(g => containsTerm(nText, g));
  if (genericTech && !hasConcreteSkill && !titleAligned && hasDescription) {
    return { keep: false, reason: 'generic-tech-title-without-skill-match' };
  }

  return {
    keep: true,
    reason: hasConcreteSkill ? `skill-match:${matched.slice(0, 3).join(',')}` : (titleAligned ? 'cv-title-match' : 'no-rejection-rule-triggered'),
  };
}

// Filter a list of normalized jobs. Pure: returns { accepted, rejected }.
function filterJobs(rawJobs, cvAnalysis) {
  const accepted = [];
  const rejected = [];
  for (const job of (rawJobs || [])) {
    const { keep, reason } = evaluateJob(job, cvAnalysis || {});
    if (keep) accepted.push(job);
    else rejected.push({ title: job.title, company: job.company, reason });
  }
  return { accepted, rejected };
}

module.exports = {
  filterJobs,
  evaluateJob,
  skillOverlap,
  detectSeniority,
  candidateLevel,
  normalize,
};