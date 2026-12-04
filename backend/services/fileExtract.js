// Secure CV text extraction (PDF + DOCX).
// - Validates size, extension, MIME type and magic bytes (never trusts name/MIME alone).
// - Never renders/executes document content as HTML (DOCX uses raw-text extraction only).
// - Never logs CV contents.
// - Throws ExtractError with a stable `code` on any failure; never invents content.

const pdfParse = require('pdf-parse');
const mammoth = require('mammoth');

const MAX_SIZE_BYTES = 20 * 1024 * 1024; // 20 MB, matches multer limit

const MIME = {
  PDF: 'application/pdf',
  DOCX: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  OCTET: 'application/octet-stream',
};

const EXT = {
  PDF: '.pdf',
  DOCX: '.docx',
};

class ExtractError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'ExtractError';
    this.code = code;
  }
}

function extOf(name) {
  const n = String(name || '').toLowerCase();
  const i = n.lastIndexOf('.');
  return i === -1 ? '' : n.slice(i);
}

// Detect the real container kind from magic bytes.
function detectSignature(buffer) {
  if (!buffer || buffer.length < 4) return null;
  const head = buffer.subarray(0, Math.min(buffer.length, 1024));
  if (head.indexOf(Buffer.from('%PDF-')) !== -1) return 'PDF';
  if (buffer[0] === 0x50 && buffer[1] === 0x4b &&
      ((buffer[2] === 0x03 && buffer[3] === 0x04) ||
       (buffer[2] === 0x05 && buffer[3] === 0x06))) {
    return 'DOCX';
  }
  return null;
}

async function parsePdf(buffer) {
  try {
    return await pdfParse(buffer);
  } catch (first) {
    console.error('PDF parse failed:', first && first.name, first && first.message);
    try {
      return await pdfParse(buffer, { version: 'v2.0.550' });
    } catch (second) {
      console.error('PDF fallback failed:', second && second.name, second && second.message);
      throw new ExtractError('PDF_PARSE_FAILED', 'PDF non lisible (chiffré ou non supporté)');
    }
  }
}

function normalizeWhitespace(text) {
  return String(text || '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .replace(/[^\S\n]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

// Validate and extract. Returns { kind, text }.
async function extractText({ buffer, mimetype, originalname }) {
  if (!buffer || buffer.length === 0) {
    throw new ExtractError('EMPTY_FILE', 'Fichier vide');
  }
  if (buffer.length > MAX_SIZE_BYTES) {
    throw new ExtractError('TOO_LARGE', 'Fichier trop volumineux (max 20 Mo)');
  }

  const ext = extOf(originalname);
  const sig = detectSignature(buffer);

  if (!sig) {
    throw new ExtractError('UNSUPPORTED_TYPE', 'Format non supporté (PDF ou DOCX uniquement)');
  }

  // Extension must agree with the real signature.
  if (ext === EXT.PDF && sig !== 'PDF') {
    throw new ExtractError('EXT_MISMATCH', 'Extension et contenu incohérents');
  }
  if (ext === EXT.DOCX && sig !== 'DOCX') {
    throw new ExtractError('EXT_MISMATCH', 'Extension et contenu incohérents');
  }
  if (ext !== EXT.PDF && ext !== EXT.DOCX) {
    throw new ExtractError('UNSUPPORTED_TYPE', 'Extension non supportée (PDF ou DOCX uniquement)');
  }

  // MIME must be plausible (octet-stream tolerated only when signature matched).
  if (mimetype && mimetype !== MIME.OCTET) {
    const expected = sig === 'PDF' ? MIME.PDF : MIME.DOCX;
    if (mimetype !== expected) {
      throw new ExtractError('EXT_MISMATCH', 'Type MIME incohérent avec le contenu');
    }
  }

  let raw = '';
  try {
    if (sig === 'PDF') {
      const parsed = await parsePdf(buffer);
      raw = parsed && parsed.text;
    } else {
      const result = await mammoth.extractRawText({ buffer });
      raw = result && result.value;
    }
  } catch (e) {
    if (e instanceof ExtractError) throw e;
    console.error('Extraction failed:', e && e.name, e && e.message);
    throw new ExtractError(sig === 'PDF' ? 'PDF_PARSE_FAILED' : 'CORRUPTED',
      sig === 'PDF' ? 'PDF non lisible (chiffré ou non supporté)' : 'Document illisible ou corrompu');
  }

  const text = normalizeWhitespace(raw);
  if (!text || text.trim().length < 30) {
    throw new ExtractError('EMPTY_TEXT', 'CV illisible');
  }
  return { kind: sig, text };
}

module.exports = {
  extractText,
  detectSignature,
  normalizeWhitespace,
  ExtractError,
  MAX_SIZE_BYTES,
  MIME,
  EXT,
};