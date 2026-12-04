// Persistent CV file storage backed by MongoDB GridFS (existing MongoDB Atlas
// integration). No new environment variables: uses the same MONGODB_URI.
// GridFS is used instead of an inline buffer because a 20 MB upload exceeds the
// 16 MB BSON document limit. Files are never served by public URL; access goes
// through authenticated routes that stream from GridFS.
//
// The bucket is injectable (setBucket) so tests can run without a real DB.

const mongoose = require('mongoose');
const { GridFSBucket } = require('mongodb');

const BUCKET_NAME = 'cvfiles';
let injectedBucket = null;

function setBucket(bucket) { injectedBucket = bucket; } // test seam
function resetBucket() { injectedBucket = null; }

function getBucket() {
  if (injectedBucket) return injectedBucket;
  const db = mongoose.connection && mongoose.connection.db;
  if (!db) throw new Error('DB_NOT_READY');
  return new GridFSBucket(db, { bucketName: BUCKET_NAME });
}

// Store a buffer and return the GridFS file id.
async function putFile({ buffer, filename, contentType, metadata }) {
  const bucket = getBucket();
  let up;
  await new Promise((resolve, reject) => {
    up = bucket.openUploadStream(filename, { metadata, contentType });
    up.on('error', reject);
    up.on('finish', resolve);
    up.end(buffer);
  });
  return up.id;
}

// Read a stored file back into a buffer (e.g. for email attachment).
function readFile(fileId) {
  const bucket = getBucket();
  return new Promise((resolve, reject) => {
    const chunks = [];
    bucket.openDownloadStream(fileId)
      .on('data', c => chunks.push(c))
      .on('error', reject)
      .on('end', () => resolve(Buffer.concat(chunks)));
  });
}

// Open a download stream (piped to the HTTP response by the route).
function openDownloadStream(fileId) {
  return getBucket().openDownloadStream(fileId);
}

async function deleteFile(fileId) {
  const bucket = getBucket();
  await bucket.delete(fileId);
}

module.exports = {
  putFile, readFile, openDownloadStream, deleteFile,
  setBucket, resetBucket, getBucket, BUCKET_NAME,
};