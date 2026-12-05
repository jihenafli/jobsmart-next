// Pure CV lifecycle policy. No I/O, no DB. Used by routes and tests.

// Pick the active CV from a list (most recent active wins).
function pickActive(list) {
  const active = (list || []).filter(c => c && c.active === true && c.status === 'active');
  if (active.length === 0) return null;
  return active.slice().sort((a, b) => new Date(b.uploadedAt || b.createdAt || 0) - new Date(a.uploadedAt || a.createdAt || 0))[0];
}

// Ids of duplicate active versions that must be deactivated, keeping `keep`.
function duplicateActiveIds(list, keep) {
  if (!keep) return [];
  return (list || [])
    .filter(c => c && c._id && String(c._id) !== String(keep._id) &&
                 c.active === true && c.status === 'active')
    .map(c => c._id);
}

// Ownership: the CV's userId must equal the authenticated user id.
function canAccess(cv, userId) {
  return !!cv && String(cv.userId) === String(userId);
}

// A CV is usable as the active CV only when processing succeeded.
function isUsable(cv) {
  return !!cv && cv.status === 'active';
}

// File type from a filename (used for metadata + download content type).
function fileTypeOf(filename) {
  const n = String(filename || '').toLowerCase();
  if (n.endsWith('.pdf')) return 'pdf';
  if (n.endsWith('.docx')) return 'docx';
  return '';
}

module.exports = { pickActive, duplicateActiveIds, canAccess, isUsable, fileTypeOf };