const test = require('node:test');
const assert = require('node:assert');
const { Readable } = require('stream');
const cvStore = require('../services/cvStore');

function makeFakeBucket() {
  const files = new Map();
  let seq = 0;
  return {
    _files: files,
    openUploadStream(filename, opts) {
      const id = 'file' + (++seq);
      const chunks = [];
      const handlers = {};
      const up = {
        id,
        on(ev, h) { handlers[ev] = h; return up; },
        end(buf) {
          chunks.push(buf);
          files.set(String(id), { filename, opts, buffer: Buffer.concat(chunks) });
          if (handlers.finish) handlers.finish();
        },
      };
      return up;
    },
    openDownloadStream(id) {
      const entry = files.get(String(id));
      const buf = entry ? entry.buffer : Buffer.alloc(0);
      let done = false;
      return new Readable({ read() { if (!done) { done = true; this.push(buf); this.push(null); } } });
    },
    delete(id, cb) { files.delete(String(id)); if (cb) cb(); },
  };
}

test('putFile stores bytes and returns an id', async () => {
  const bucket = makeFakeBucket();
  cvStore.setBucket(bucket);
  const id = await cvStore.putFile({ buffer: Buffer.from('hello'), filename: 'cv.pdf', contentType: 'application/pdf', metadata: { userId: 'u1' } });
  assert.ok(id);
  assert.strictEqual(bucket._files.size, 1);
  const back = await cvStore.readFile(id);
  assert.strictEqual(back.toString(), 'hello');
  cvStore.resetBucket();
});

test('readFile returns the stored buffer', async () => {
  const bucket = makeFakeBucket();
  cvStore.setBucket(bucket);
  const id = await cvStore.putFile({ buffer: Buffer.from('abc'), filename: 'cv.docx', contentType: 'application/octet-stream' });
  const back = await cvStore.readFile(id);
  assert.strictEqual(back.toString(), 'abc');
  cvStore.resetBucket();
});

test('deleteFile removes the stored file', async () => {
  const bucket = makeFakeBucket();
  cvStore.setBucket(bucket);
  const id = await cvStore.putFile({ buffer: Buffer.from('x'), filename: 'cv.pdf', contentType: 'application/pdf' });
  await cvStore.deleteFile(id);
  assert.strictEqual(bucket._files.size, 0);
  cvStore.resetBucket();
});

test('openDownloadStream yields the bytes', async () => {
  const bucket = makeFakeBucket();
  cvStore.setBucket(bucket);
  const id = await cvStore.putFile({ buffer: Buffer.from('stream'), filename: 'cv.pdf', contentType: 'application/pdf' });
  const chunks = [];
  await new Promise((resolve, reject) => {
    cvStore.openDownloadStream(id).on('data', c => chunks.push(c)).on('error', reject).on('end', resolve);
  });
  assert.strictEqual(Buffer.concat(chunks).toString(), 'stream');
  cvStore.resetBucket();
});

test('getBucket throws DB_NOT_READY without a connection', () => {
  cvStore.resetBucket();
  assert.throws(() => cvStore.getBucket(), /DB_NOT_READY/);
});