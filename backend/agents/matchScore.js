// Explainable, weighted match scoring (deterministic, no I/O, no AI).
// Produces a 0..100 score from CV/job evidence only.
//
// Dimensions and weights (sum = 100):
//   role 20 | required skills 35 | preferred skills 10 | experience 15
//   education 10 | location 5 | language 5
//
// Missing information is treated as UNKNOWN, not as a mismatch: a dimension with
// no evidence is marked available=false and excluded from the weighted average
// (transparent normalization). It is never counted as a zero and never inflates
// the score. Caps prevent inflated scores on weak evidence.

const {
  skillOverlap, skillsInText, titlesEquivalent, normalize, containsTerm,
  parseExperienceYears, educationLevel, parseLanguageRequirement,
  canonicalSkill, skillLabel,
} = require('./normalize');
const { candidateLevel } = require('./jobFilter');

function clamp(n) { return Math.max(0, Math.min(100, Math.round(n))); }
function r1(n) { return Math.round(n * 10) / 10; }

function jobText(job) { return `${job.title || ''} ${job.description || ''}`; }

// 1) Role / title relevance (0..1)
function roleDimension(cv, job) {
  const jt = job.title || '';
  const cvTitles = cv.jobTitles || [];
  if (!jt) return { available: true, score: 0, detail: "L'offre n'a pas de titre." };
  for (const ct of cvTitles) {
    if (titlesEquivalent(jt, ct)) {
      return { available: true, score: 1, detail: `Le poste « ${jt} » correspond à votre profil (${ct}).` };
    }
  }
  const jtTok = new Set(normalize(jt).split(' ').filter(Boolean));
  let best = 0;
  for (const ct of cvTitles) {
    const ctTok = normalize(ct).split(' ').filter(Boolean);
    const overlap = ctTok.filter(t => jtTok.has(t)).length;
    if (overlap > best) best = overlap;
  }
  if (best >= 2) return { available: true, score: 0.5, detail: `Titre proche de votre expérience (${jt}).` };
  if (best === 1) return { available: true, score: 0.25, detail: `Titre peu lié à votre expérience (${jt}).` };
  return { available: true, score: 0, detail: `Le poste « ${jt} » ne correspond pas à vos titres connus.` };
}

// 2) Required skills (0..1)
// Single canonical comparison: a skill is matched when the CV skill's canonical
// key is among the job's canonical skills. `matched` keeps original CV labels
// (human-readable); `missing` uses canonical labels for skills NOT matched.
// A skill can never be both matched and missing.
function requiredSkillsDimension(cv, job) {
  const text = jobText(job);
  const cvSkills = cv.skills || [];
  const jobSkills = skillsInText(text);
  if (jobSkills.length === 0) {
    return { available: false, score: 0, detail: "L'offre ne précise pas de compétences identifiables.", matched: [], jobSkills: [], missing: [] };
  }

  const matchedCanonical = new Set();
  const matched = [];
  const seen = new Set();
  for (const cs of cvSkills) {
    const key = normalize(cs);
    if (!key || seen.has(key)) continue; // duplicates never inflate
    seen.add(key);
    const canon = canonicalSkill(cs);
    if (canon && jobSkills.includes(canon)) {
      matchedCanonical.add(canon);
      matched.push(cs);
    }
  }

  const missing = jobSkills.filter(js => !matchedCanonical.has(js)).map(skillLabel);

  if (cvSkills.length === 0) {
    return { available: true, score: 0, detail: "Le CV n'a pas encore été analysé (compétences inconnues).", matched: [], jobSkills, missing };
  }

  const score = Math.min(1, matchedCanonical.size / jobSkills.length);
  const detail = matchedCanonical.size > 0
    ? `${matchedCanonical.size}/${jobSkills.length} compétences requises présentes dans le CV.`
    : `Aucune des compétences requises (${jobSkills.slice(0, 5).map(skillLabel).join(', ')}) n'est présente dans le CV.`;
  return { available: true, score, detail, matched, jobSkills, missing };
}

// 3) Preferred skills (0..1)
function preferredSkillsDimension(cv, job) {
  const desc = String(job.description || '');
  const prefText = desc
    .split(/(?<=[.!?])\s+/)
    .filter(s => /(souhait|plus|nice to have|preferred|asset|a l aise|serait un)/i.test(s))
    .join(' ');
  const prefSkills = skillsInText(prefText);
  if (prefSkills.length === 0) {
    return { available: false, score: 0, detail: "L'offre ne distingue pas de compétences « souhaitées ».", matched: [], prefSkills: [] };
  }
  const cvSkills = cv.skills || [];
  const matched = prefSkills.filter(ps => cvSkills.some(cs => skillOverlap([cs], prefText).matched.length > 0));
  const score = matched.length / prefSkills.length;
  return {
    available: true, score, matched, prefSkills,
    detail: `${matched.length}/${prefSkills.length} compétences souhaitées présentes.`,
  };
}

// 4) Experience compatibility (0..1)
function experienceDimension(cv, job) {
  const years = parseExperienceYears(jobText(job));
  if (years === null) {
    return { available: false, score: 0, detail: "L'offre ne précise pas d'exigence d'expérience." };
  }
  const level = candidateLevel(cv); // 'junior' | 'mid' | 'senior'
  if (level === 'mid') {
    return { available: false, score: 0, detail: "Niveau d'expérience du CV non précisé." };
  }
  // Representative proxy from the CV level (documented, not an invented number
  // of months): junior=0, mid=2, senior=5 years.
  const candYears = level === 'senior' ? 5 : level === 'mid' ? 2 : 0;
  let score;
  let detail;
  if (candYears >= years) {
    score = 1;
    detail = years === 0
      ? "L'offre est accessible sans expérience (débutant accepté)."
      : `Votre niveau (${level}) répond à l'exigence (${years} an(s)).`;
  } else if (years <= 1) { score = 0.8; detail = `L'offre demande ${years} an(s) d'expérience; votre CV indique un niveau ${level}.`; }
  else if (years <= 3) { score = 0.5; detail = `L'offre demande ${years} an(s) d'expérience; votre CV indique un niveau ${level}.`; }
  else { score = 0.25; detail = `L'offre demande ${years} an(s) d'expérience; votre CV indique un niveau ${level}.`; }
  return { available: true, score, detail, requiredYears: years, candidateLevel: level };
}

// 5) Education compatibility (0..1)
function educationDimension(cv, job) {
  const jobEdu = educationLevel(jobText(job));
  if (jobEdu === null) {
    return { available: false, score: 0, detail: "L'offre ne précise pas de diplôme requis." };
  }
  const candEdu = educationLevel(cv.education);
  if (candEdu === null) {
    return { available: false, score: 0, detail: "Diplôme du CV non précisé." };
  }
  const score = candEdu >= jobEdu ? 1 : Math.max(0.3, candEdu / jobEdu);
  const detail = candEdu >= jobEdu
    ? 'Votre diplôme couvre le niveau demandé.'
    : 'Votre diplôme est inférieur au niveau demandé.';
  return { available: true, score, detail };
}

// 6) Location compatibility (0..1)
function locationDimension(cv, job) {
  const candLoc = cv.location;
  const jobLoc = job.location;
  if (!candLoc || !jobLoc || jobLoc === 'Non précisé') {
    return { available: false, score: 0, detail: "Localisation non comparable (offre ou CV non précisé)." };
  }
  const a = normalize(candLoc);
  const b = normalize(jobLoc);
  const score = (a.includes(b) || b.includes(a)) ? 1 : 0.4;
  return { available: true, score, detail: score === 1 ? 'Localisation compatible.' : 'Localisation différente.' };
}

// 7) Language compatibility (0..1)
function languageDimension(cv, job) {
  const req = parseLanguageRequirement(jobText(job));
  if (!req) {
    return { available: false, score: 0, detail: "L'offre ne précise pas d'exigence de langue." };
  }
  const langs = (cv.languages || []).map(normalize);
  if (langs.length === 0) {
    return { available: false, score: 0, detail: "Langues du CV non précisées." };
  }
  const has = langs.some(l => l.includes(req.language));
  const score = has ? (req.fluent ? 0.9 : 1) : 0.3;
  const detail = has
    ? `Votre CV indique la langue demandée (${req.language}).`
    : `L'offre demande la langue ${req.language}, absente de votre CV.`;
  return { available: true, score, detail };
}

// Full deterministic evaluation -> { score, breakdown, ...explanations }.
function scoreMatchDeterministic(cvAnalysis, job) {
  const cv = cvAnalysis || {};
  const j = job || {};

  const dims = [
    { key: 'role', label: 'Pertinence du poste', weight: 20, ...roleDimension(cv, j) },
    { key: 'requiredSkills', label: 'Compétences requises', weight: 35, ...requiredSkillsDimension(cv, j) },
    { key: 'preferredSkills', label: 'Compétences souhaitées', weight: 10, ...preferredSkillsDimension(cv, j) },
    { key: 'experience', label: 'Expérience', weight: 15, ...experienceDimension(cv, j) },
    { key: 'education', label: 'Formation', weight: 10, ...educationDimension(cv, j) },
    { key: 'location', label: 'Localisation', weight: 5, ...locationDimension(cv, j) },
    { key: 'language', label: 'Langue', weight: 5, ...languageDimension(cv, j) },
  ];

  const available = dims.filter(d => d.available);
  const totalW = available.reduce((s, d) => s + d.weight, 0);
  let score = totalW > 0
    ? available.reduce((s, d) => s + d.weight * d.score, 0) / totalW * 100
    : 0;

  // Confidence cap: too little evidence -> do not present a confident score.
  if (available.length < 2) score = Math.min(score, 60);

  // Evidence cap: no skill match and no meaningful title match -> low.
  const req = dims.find(d => d.key === 'requiredSkills');
  const role = dims.find(d => d.key === 'role');
  const hasPositiveEvidence = (req && req.matched && req.matched.length > 0) || (role && role.score >= 0.5);
  if (!hasPositiveEvidence) score = Math.min(score, 25);

  score = clamp(score);

  const breakdown = dims.map(d => ({
    key: d.key,
    label: d.label,
    weight: d.weight,
    available: d.available,
    score: Math.round(d.score * 100),
    points: Math.round(d.weight * d.score),
    detail: d.detail,
  }));

  const matchedSkills = req && req.matched ? req.matched : [];
  const missingRequiredSkills = req && req.missing ? req.missing : [];
  const matchedPreferredSkills = dims.find(d => d.key === 'preferredSkills').matched || [];

  const strengths = [];
  if (role.score >= 0.5) strengths.push(role.detail);
  if (matchedSkills.length > 0) strengths.push(`Compétences correspondantes : ${matchedSkills.slice(0, 5).join(', ')}.`);
  const exp = dims.find(d => d.key === 'experience');
  if (exp.available && exp.score >= 0.8) strengths.push(exp.detail);
  const edu = dims.find(d => d.key === 'education');
  if (edu.available && edu.score >= 0.8) strengths.push(edu.detail);

  const gaps = [];
  if (missingRequiredSkills.length > 0) gaps.push(`Compétences requises absentes : ${missingRequiredSkills.slice(0, 5).join(', ')}.`);
  if (exp.available && exp.score < 0.8) gaps.push(exp.detail);
  const lang = dims.find(d => d.key === 'language');
  if (lang.available && lang.score < 0.5) gaps.push(lang.detail);

  let recommendation;
  if (score >= 70) recommendation = 'Candidature recommandée : profil aligné sur les exigences principales.';
  else if (score >= 45) recommendation = 'Candidature pertinente avec quelques écarts à combler (voir les manques).';
  else recommendation = 'Adéquation faible : priorités d\'expérience ou de compétences non couvertes.';

  return {
    score,
    deterministicScore: score,
    breakdown,
    matchedSkills,
    missingRequiredSkills,
    matchedPreferredSkills,
    experienceAssessment: exp.detail,
    educationAssessment: edu.detail,
    locationAssessment: dims.find(d => d.key === 'location').detail,
    languageAssessment: lang.detail,
    strengths,
    gaps,
    recommendation,
  };
}

// Backward-compatible numeric score.
function deterministicScore(cvAnalysis, job) {
  return scoreMatchDeterministic(cvAnalysis, job).score;
}

module.exports = {
  scoreMatchDeterministic,
  deterministicScore,
  roleDimension,
  requiredSkillsDimension,
  preferredSkillsDimension,
  experienceDimension,
  educationDimension,
  locationDimension,
  languageDimension,
  clamp,
};