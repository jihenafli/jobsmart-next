// Offline email verification utility (P5).
// No network requests, no package installs. Pure local validation.
// Syntax validity or MX existence alone NEVER means an email belongs to
// the company or is verified. companyEmailVerified stays false unless an
// explicitly trusted process confirms it.

// Well-known disposable email domains (local knowledge, not downloaded).
const DISPOSABLE_DOMAINS = new Set([
  'mailinator.com',
  'guerrillamail.com',
  '10minutemail.com',
  'tempmail.com',
  'yopmail.com',
  'dispostable.com',
  'trashmail.com',
  'maildrop.cc',
  'getnada.com',
  'temp-mail.org',
]);

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function isSyntaxValid(email) {
  if (typeof email !== 'string' || !email.trim()) return false;
  return EMAIL_REGEX.test(email.trim());
}

function getDomain(email) {
  if (typeof email !== 'string') return null;
  const parts = email.trim().split('@');
  if (parts.length !== 2) return null;
  return parts[1].toLowerCase();
}

function isDisposableDomain(email) {
  const domain = getDomain(email);
  return domain ? DISPOSABLE_DOMAINS.has(domain) : false;
}

// Optional MX verification. Not performed in this phase (no network).
// Returns null to indicate "not checked".
function checkMX() {
  return null;
}

function verifyEmail(email) {
  const syntaxValid = isSyntaxValid(email);
  const mxValid = null; // not checked in this phase
  let companyEmailVerified = false;
  let reason;

  if (!syntaxValid) {
    reason = 'email invalide';
  } else if (isDisposableDomain(email)) {
    reason = 'domaine jetable';
  } else {
    // Syntax is valid and domain is not disposable, but the email has not
    // been confirmed to belong to the company. Do not auto-verify.
    companyEmailVerified = false;
    reason = 'email non vérifié';
  }

  return { syntaxValid, mxValid, companyEmailVerified, reason };
}

module.exports = { verifyEmail, isSyntaxValid, isDisposableDomain, checkMX, DISPOSABLE_DOMAINS };
