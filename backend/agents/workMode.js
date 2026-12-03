// Work mode + location consistency (P4). Pure functions, no I/O.
// Backward-compatible: keeps original provider fields, adds workMode + location.

const REMOTE_TEXT = ['remote', 'worldwide', 'anywhere', 'work from home', 'wfh', 'telecommute', 'teletravail'];
const HYBRID_TEXT = ['hybrid', 'hybride', 'mixte', 'flexible office'];

function norm(s) {
  return String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim();
}

function has(text, list) {
  const n = norm(text);
  return list.some(w => (` ${n} `).includes(` ${w} `) || n.includes(w));
}

// Classify work mode. Structured job_is_remote is the primary remote signal.
// Textual hints only apply to reliable location fields (never title alone).
// Precedence (exact):
//   1) hybrid text (title/location) => 'hybrid'  (wins even over job_is_remote=true)
//   2) structured job_is_remote === true => 'remote'
//   3) remote location text (Remote/Worldwide/Anywhere/WFH) => 'remote'
//   4) otherwise => 'onsite'
// Structured remote does NOT override hybrid text.
function classifyWorkMode({ jobIsRemote, locationText, hybridText }) {
  if (has(hybridText, HYBRID_TEXT)) return 'hybrid';
  if (jobIsRemote === true) return 'remote';
  if (has(locationText, REMOTE_TEXT)) return 'remote';
  return 'onsite';
}

// Compute a consistent location string. Never invents cities/countries.
// Only ACTUAL city/country are used. The search-country fallback is NOT a real
// job location and must never be presented as one.
function computeLocation({ workMode, city, country }) {
  if (city) return country ? `${city}, ${country}` : String(city);
  if (workMode === 'remote') return 'Remote';
  if (workMode === 'hybrid') return 'Hybride (lieu non précisé)';
  // onsite or unknown with no actual city/country -> never a fallback location
  return 'Non précisé';
}

module.exports = { classifyWorkMode, computeLocation, REMOTE_TEXT, HYBRID_TEXT };