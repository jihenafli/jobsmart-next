// Robust job deduplication (P3). Pure functions, no I/O, no mutation.
// Conservative: merges only strong-evidence duplicates; preserves distinct roles.

function normalize(s) {
  return String(s || '')
    .toLowerCase()
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9+#.\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizeCompany(s) {
  return normalize(s)
    .replace(/\b(inc|llc|ltd|limited|corp|corporation|company|co|sa|sarl|groupe|group|holdings?)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizeLocation(s) {
  return normalize(s).replace(/\s+/g, ' ').trim();
}

// Strip tracking params; keep only meaningful path segments.
function canonicalUrl(u) {
  let s = String(u || '').trim();
  if (!s) return '';
  s = s.replace(/^https?:\/\//i, '').replace(/^www\./i, '');
  const q = s.indexOf('?');
  if (q !== -1) s = s.slice(0, q);
  const h = s.indexOf('#');
  if (h !== -1) s = s.slice(0, h);
  return s.replace(/\/+$/, '').toLowerCase();
}

function completeness(job) {
  let n = 0;
  if (job.jobId) n += 2;
  if (job.url || job.applyLink) n += 2;
  if (job.description) n += 2;
  if (job.salary && job.salary !== 'Selon profil') n += 1;
  if (job.postedAt) n += 1;
  if (job.companyEmailVerified === true && job.companyEmail) n += 2;
  else if (job.companyEmail) n += 1;
  if (job.platform) n += 1;
  return n;
}

// Choose the more complete record; never invent fields.
// A verified company email record always wins over an unverified one,
// regardless of other completeness fields. Completeness only breaks ties
// when verification status is equal.
function pickBetter(a, b) {
  const aVerified = a.companyEmailVerified === true;
  const bVerified = b.companyEmailVerified === true;
  if (aVerified && !bVerified) return a;
  if (bVerified && !aVerified) return b;
  const ca = completeness(a);
  const cb = completeness(b);
  if (cb > ca) return b;
  if (ca > cb) return a;
  return a; // stable: keep first on tie
}

// Conservative duplicate keys (array). A job may match on any key.
// The title+company+location key is only used when there is NO jobId, so that
// distinct vacancies with different IDs are never merged on title alone.
function dedupeKeys(job, index = 0) {
  const keys = [];
  if (job.jobId) keys.push(`id:${job.jobId}`);
  const url = canonicalUrl(job.url || job.applyLink);
  if (url) keys.push(`url:${url}`);
  if (!job.jobId) {
    const title = normalize(job.title);
    const company = normalizeCompany(job.company);
    const loc = normalizeLocation(job.location);
    if (title && company && loc) {
      // P4: work mode must match. Missing workMode is 'unknown' and is NEVER
      // coerced to onsite/remote. Unknown jobs are never merged via tcl; a
      // per-record unique key keeps each unknown record distinct.
      const wm = job.workMode || 'unknown';
      if (wm === 'unknown') {
        keys.push(`uk:${index}:${title}|${company}|${loc}`);
      } else {
        keys.push(`tcl:${title}|${company}|${loc}|${wm}`);
      }
    }
  }
  return keys;
}

// Deduplicate a list of jobs. Returns a NEW array; inputs are not mutated.
// Union-find over shared keys merges only strong-evidence duplicates.
function dedupeJobs(jobs) {
  const list = jobs || [];
  const parent = list.map((_, i) => i);
  const find = (i) => { while (parent[i] !== i) { parent[i] = parent[parent[i]]; i = parent[i]; } return i; };
  const union = (a, b) => { const ra = find(a), rb = find(b); if (ra !== rb) parent[rb] = ra; };

  const keyOwner = new Map();
  for (let i = 0; i < list.length; i++) {
    for (const key of dedupeKeys(list[i], i)) {
      if (keyOwner.has(key)) union(i, keyOwner.get(key));
      else keyOwner.set(key, i);
    }
  }

  const groups = new Map();
  for (let i = 0; i < list.length; i++) {
    const root = find(i);
    if (!groups.has(root)) groups.set(root, []);
    groups.get(root).push(list[i]);
  }

  const out = [];
  for (const group of groups.values()) {
    let best = group[0];
    for (let k = 1; k < group.length; k++) best = pickBetter(best, group[k]);
    out.push(best);
  }
  return out;
}

module.exports = { dedupeJobs, dedupeKeys, canonicalUrl, normalizeCompany, normalizeLocation, completeness };