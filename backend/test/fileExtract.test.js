// PDF text extraction is delegated to the unchanged `pdf-parse` dependency.
// We unit-test the fileExtract PDF branch (signature + delegation + errors) with
// a mocked parser; DOCX uses the real mammoth parser with generated fixtures.
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const { makeDocx, LONG_TEXT } = require('./helpers');

const pdfPath = require.resolve('pdf-parse', { paths: [path.join(__dirname, '..')] });
let pdfMode = 'ok';
let pdfCalls = 0;
let pdfOptions = null;
require.cache[pdfPath] = {
  id: pdfPath, filename: pdfPath, loaded: true,
  exports: async (buffer, options) => {
    pdfCalls += 1;
    pdfOptions = options;
    if (pdfMode === 'ok') return { text: LONG_TEXT };
    if (pdfMode === 'fallback' && options && options.version === 'v2.0.550') return { text: LONG_TEXT };
    throw new Error('corrupt pdf');
  },
};

const { extractText, ExtractError, MAX_SIZE_BYTES } = require('../services/fileExtract');

const PDF_MIME = 'application/pdf';
const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const pdfBuf = () => Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(32, 0x20)]);

async function codeOf(fn) {
  try { await fn(); return null; }
  catch (e) { return e instanceof ExtractError ? e.code : 'UNEXPECTED:' + e.message; }
}

test('valid PDF extraction (pdf-parse branch)', async () => {
  pdfMode = 'ok';
  const { kind, text } = await extractText({ buffer: pdfBuf(), mimetype: PDF_MIME, originalname: 'cv.pdf' });
  assert.strictEqual(kind, 'PDF');
  assert.ok(text.includes('Amine'));
});

test('corrupted PDF -> PDF_PARSE_FAILED', async () => {
  pdfMode = 'throw';
  assert.strictEqual(await codeOf(() => extractText({ buffer: pdfBuf(), mimetype: PDF_MIME, originalname: 'cv.pdf' })), 'PDF_PARSE_FAILED');
  pdfMode = 'ok';
});

test('PDF with leading bytes before header is accepted', async () => {
  pdfMode = 'ok';
  const buf = Buffer.concat([Buffer.alloc(16, 0x20), pdfBuf()]);
  const { kind } = await extractText({ buffer: buf, mimetype: PDF_MIME, originalname: 'cv.pdf' });
  assert.strictEqual(kind, 'PDF');
});

test('PDF parser uses v2.0.550 on the first call', async () => {
  pdfMode = 'fallback';
  pdfCalls = 0;
  pdfOptions = null;
  const { kind, text } = await extractText({ buffer: pdfBuf(), mimetype: PDF_MIME, originalname: 'cv.pdf' });
  assert.strictEqual(kind, 'PDF');
  assert.ok(text.includes('Amine'));
  assert.strictEqual(pdfCalls, 1);
  assert.strictEqual(pdfOptions.version, 'v2.0.550');
  pdfMode = 'ok';
});

test('valid DOCX extraction (real mammoth)', async () => {
  const buf = await makeDocx(LONG_TEXT);
  const { kind, text } = await extractText({ buffer: buf, mimetype: DOCX_MIME, originalname: 'cv.docx' });
  assert.strictEqual(kind, 'DOCX');
  assert.ok(text.includes('Comptabilite'));
});

test('empty DOCX -> EMPTY_TEXT', async () => {
  const buf = await makeDocx('');
  assert.strictEqual(await codeOf(() => extractText({ buffer: buf, mimetype: DOCX_MIME, originalname: 'cv.docx' })), 'EMPTY_TEXT');
});

test('corrupted DOCX -> CORRUPTED', async () => {
  const buf = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.alloc(64, 0xff)]);
  assert.strictEqual(await codeOf(() => extractText({ buffer: buf, mimetype: DOCX_MIME, originalname: 'cv.docx' })), 'CORRUPTED');
});

test('unsupported extension -> UNSUPPORTED_TYPE', async () => {
  assert.strictEqual(await codeOf(() => extractText({ buffer: pdfBuf(), mimetype: PDF_MIME, originalname: 'cv.txt' })), 'UNSUPPORTED_TYPE');
});

test('MIME/extension mismatch -> EXT_MISMATCH', async () => {
  assert.strictEqual(await codeOf(() => extractText({ buffer: pdfBuf(), mimetype: DOCX_MIME, originalname: 'cv.pdf' })), 'EXT_MISMATCH');
});

test('empty file -> EMPTY_FILE', async () => {
  assert.strictEqual(await codeOf(() => extractText({ buffer: Buffer.alloc(0), mimetype: PDF_MIME, originalname: 'cv.pdf' })), 'EMPTY_FILE');
});

test('oversize file -> TOO_LARGE', async () => {
  const buf = Buffer.alloc(MAX_SIZE_BYTES + 1, 0x41);
  assert.strictEqual(await codeOf(() => extractText({ buffer: buf, mimetype: PDF_MIME, originalname: 'cv.pdf' })), 'TOO_LARGE');
});

test('PDF regression: branch still returns text after DOCX support', async () => {
  pdfMode = 'ok';
  const { text } = await extractText({ buffer: pdfBuf(), mimetype: PDF_MIME, originalname: 'cv.pdf' });
  assert.ok(text.length > 30);
});