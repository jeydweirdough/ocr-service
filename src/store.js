'use strict';

/**
 * Job records (SQLite in the data volume) and their files (data/<tenant>/<job id>/).
 * Every read and write names the tenant: one company never sees another's jobs or files.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const Database = require('better-sqlite3');
const config = require('./config');

fs.mkdirSync(config.dataDir, { recursive: true });
const db = new Database(path.join(config.dataDir, 'ocr.db'));
db.pragma('journal_mode = WAL');
db.exec(`
  CREATE TABLE IF NOT EXISTS jobs (
    id TEXT PRIMARY KEY,
    tenant TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('queued', 'running', 'done', 'failed')),
    profile TEXT NOT NULL,
    ref TEXT,
    file_name TEXT,
    mime TEXT,
    size INTEGER,
    pages INTEGER,
    method TEXT,
    language TEXT,
    attempts INTEGER NOT NULL DEFAULT 0,
    error TEXT,
    fields TEXT,
    created_at TEXT NOT NULL,
    started_at TEXT,
    finished_at TEXT,
    expires_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_jobs_tenant ON jobs(tenant, created_at);
  CREATE INDEX IF NOT EXISTS idx_jobs_status ON jobs(status, created_at);
`);

const now = () => new Date().toISOString();
const jobDir = (tenant, id) => path.join(config.dataDir, 'files', tenant, id);

function create({ tenant, profile, ref, fileName, mime, size, language }) {
  const id = crypto.randomUUID();
  const expires = new Date(Date.now() + config.retentionHours * 3600 * 1000).toISOString();
  fs.mkdirSync(jobDir(tenant, id), { recursive: true });
  db.prepare(
    `INSERT INTO jobs (id, tenant, status, profile, ref, file_name, mime, size, language, created_at, expires_at)
     VALUES (?, ?, 'queued', ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(id, tenant, profile, ref || null, fileName || null, mime || null, size || null, language, now(), expires);
  return id;
}

const get = (tenant, id) => db.prepare('SELECT * FROM jobs WHERE tenant = ? AND id = ?').get(tenant, id);
const queuedCount = (tenant) => db.prepare("SELECT COUNT(*) AS n FROM jobs WHERE tenant = ? AND status IN ('queued', 'running')").get(tenant).n;

/** Take the oldest queued job (one at a time: the queue is the only caller). */
function claimNext() {
  const job = db.prepare("SELECT * FROM jobs WHERE status = 'queued' ORDER BY created_at LIMIT 1").get();
  if (!job) return null;
  const r = db.prepare("UPDATE jobs SET status = 'running', started_at = ?, attempts = attempts + 1 WHERE id = ? AND status = 'queued'").run(now(), job.id);
  return r.changes ? { ...job, status: 'running' } : null;
}

function finish(id, { pages, method, fields }) {
  db.prepare("UPDATE jobs SET status = 'done', pages = ?, method = ?, fields = ?, error = NULL, finished_at = ? WHERE id = ?")
    .run(pages ?? null, method, JSON.stringify(fields || {}), now(), id);
}
function fail(id, message) {
  db.prepare("UPDATE jobs SET status = 'failed', error = ?, finished_at = ? WHERE id = ?").run(String(message).slice(0, 500), now(), id);
}

/** After a restart, jobs that were running go back in the queue (once); after that they fail. */
function recover() {
  db.prepare("UPDATE jobs SET status = 'failed', error = 'Stopped while processing (service restarted twice).', finished_at = ? WHERE status = 'running' AND attempts >= 2").run(now());
  return db.prepare("UPDATE jobs SET status = 'queued', started_at = NULL WHERE status = 'running'").run().changes;
}

function remove(tenant, id) {
  fs.rmSync(jobDir(tenant, id), { recursive: true, force: true });
  return db.prepare('DELETE FROM jobs WHERE tenant = ? AND id = ?').run(tenant, id).changes;
}

/** Jobs past their retention time: files and record removed. */
function purgeExpired() {
  const old = db.prepare('SELECT tenant, id FROM jobs WHERE expires_at < ?').all(now());
  for (const j of old) remove(j.tenant, j.id);
  return old.length;
}

module.exports = { db, create, get, queuedCount, claimNext, finish, fail, recover, remove, purgeExpired, jobDir };
