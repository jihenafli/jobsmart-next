// Deterministic match scoring (P2). Pure functions, no I/O.
// Produces a 0..100 score from CV/job evidence only. No AI, no network.
// Missing data is never treated as a confirmed match.

const { skillOverlap, detectSeniority, candidateLevel, normalize } = require('./jobFilter');

function clamp(n) { return Math.max(0, Math.min(100, Math.round(n))); }

// Title/role relevance: 0..40
function titleScore(jobTitle, cvJobTitles) {
  const jt = normalize(jobTitle);
  const titles = (cvJobTitles || []).map(normalize).filter(Boolean);
  if (!jt || titles.length === 0) return 0;
  for (const ct of titles) {
    if (jt === ct) return 40;
    if (jt.includes(ct) || ct.includes(jt)) return 30;
    // token overlap (e.g. "frontend react developer" vs "frontend developer")
    const jtTok = new Set(jt.split(' '));
    const ctTok = ct.split(' ');
    const overlap = ctTok.filter(t => jtTok.has(t)).length;
    if (overlap >= 2) return 20;
  }
  return 0;
}

// Skills relevance: 0..40
function skillsScore(matchedCount, totalCvSkills) {
  if (!totalCvSkills || matchedCount <= 0) return 0;
  const ratio = matchedCount / totalCvSkills;
  return clamp(ratio * 40);
}

// Experience/seniority compatibility: 0..20.
// Evidence-based: awards points only when BOTH candidate level and job level
// are actually known. Unknown candidate level or unknown job seniority => 0
// (missing data is never treated as a confirmed match).
function experienceScore(cvAnalysis, job) {
  const cand = candidateLevel(cvAnalysis); // 'senior' | 'junior' | 'mid' (mid = unknown/unspecified)
  const text = `${job.title || ''} ${job.description || ''}`;
  const jobLevel = detectSeniority(text);  // 'senior' | 'junior' | 'mid' (mid = no marker)
  const candKnown = cand !== 'mid';
  const jobKnown = jobLevel !== 'mid';
  if (!candKnown || !jobKnown) return 0; // no evidence on one side -> no points
  if (cand === 'senior' && jobLevel === 'senior') return 20;
  if (cand === 'senior' && jobLevel === 'junior') return 8; // overqualified
  if (cand === 'junior' && jobLevel === 'junior') return 20;
  if (cand === 'junior' && jobLevel === 'senior') return 0; // P1 usually filters this out
  return 12;
}

// Deterministic score in 0..100.
function deterministicScore(cvAnalysis, job) {
  const cv = cvAnalysis || {};
  const cvSkills = cv.skills || [];
  const cvJobTitles = cv.jobTitles || [];
  const text = `${job.title || ''} ${job.description || ''}`;

  const { matched } = skillOverlap(cvSkills, text);
  const tScore = titleScore(job.title, cvJobTitles);      // 0..40
  const sScore = skillsScore(matched.length, cvSkills.length); // 0..40
  const eScore = experienceScore(cv, job);                // 0..20

  const raw = tScore + sScore + eScore;

  // Confidence penalty: avoid inflated scores on weak evidence.
  const hasDescription = String(job.description || '').trim().length > 0;
  let penalty = 0;
  if (!hasDescription) penalty += 8;
  if (cvSkills.length === 0) penalty += 6;
  if (matched.length === 1 && cvSkills.length >= 3) penalty += 6; // single weak match

  let score = raw - penalty;

  // Evidence cap: with NO concrete skill match and NO meaningful title match,
  // there is no positive evidence of compatibility -> cap low. A weak 2-token
  // title overlap alone (20) must not yield a "medium" score.
  const hasPositiveEvidence = matched.length > 0 || tScore >= 30;
  if (!hasPositiveEvidence) score = Math.min(score, 25);

  return clamp(score);
}

module.exports = { deterministicScore, titleScore, skillsScore, experienceScore, clamp };