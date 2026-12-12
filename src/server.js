'use strict';

/**
 * Bishnoi Lens: one place every Bishnoi One app sends a scan, screenshot or PDF to get
 * machine-readable text, a searchable PDF and the fields its form needs.
 *
 * Server-to-server only: each app calls it from its own backend with its company key, after its
 * own permission checks, so people never reach this service directly.
 *
 *   POST   /v1/jobs                 multipart: file, profile (receipt | payment_proof | customer | order | none),
 *                                   ref (your own id, optional), lang (optional), ?wait=<seconds> (optional)
 *   GET    /v1/jobs/:id             status (queued | running | done | failed), fields, error
 *   GET    /v1/jobs/:id/text        plain text
 *   GET    /v1/jobs/:id/json        method, pages, fields, word boxes, text
 *   GET    /v1/jobs/:id/pdf         searchable PDF (selectable, copyable text)
 *   DELETE /v1/jobs/:id             remove the job and its files now (otherwise after OCR_RETENTION_HOURS)
 *   GET    /v1/info                 profiles, languages, limits, queue
 *   GET    /health                  no key needed
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const multer = require('multer');
const config = require('./config');
const store = require('./store');
const queue = require('./queue');
const engine = require('./engine');
const extract = require('./extract');

const app = express();
app.disable('x-powered-by');
app.use((req, res, next) => {
  res.set({ 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' });
  next();
});

const fail = (res, status, code, message) => res.status(status).json({ success: false, error: { code, message } });

app.get('/health', (_req, res) => res.json({ ok: true }));

/** The company the key belongs to (keys are kept only as hashes). */
function auth(req, res, next) {
  const m = String(req.headers.authorization || '').match(/^Bearer\s+(.+)$/i);
  const tenant = m ? config.tenants.get(crypto.createHash('sha256').update(m[1].trim()).digest('hex')) : null;
  if (!tenant) return fail(res, 401, 'UNAUTHORIZED', 'A valid company key is required.');
  req.tenant = tenant;
  return next();
}

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: config.maxBytes, files: 1, fields: 10 } });

function view(job) {
  if (!job) return null;
  const base = `/v1/jobs/${job.id}`;
  return {
    id: job.id, status: job.status, profile: job.profile, ref: job.ref,
    file: { name: job.file_name, mime: job.mime, size: job.size },
    pages: job.pages, method: job.method, language: job.language,
    fields: job.fields ? JSON.parse(job.fields) : null,
    error: job.error,
    created_at: job.created_at, started_at: job.started_at, finished_at: job.finished_at, expires_at: job.expires_at,
    links: job.status === 'done' ? { text: `${base}/text`, json: `${base}/json`, pdf: `${base}/pdf` } : null
  };
}

app.post('/v1/jobs', auth, (req, res) => {
  upload.single('file')(req, res, async (err) => {
    if (err) {
      if (err.code === 'LIMIT_FILE_SIZE') return fail(res, 413, 'TOO_LARGE', `The file is over ${Math.round(config.maxBytes / 1048576)} MB.`);
      return fail(res, 400, 'BAD_UPLOAD', err.message);
    }
    if (!req.file) return fail(res, 400, 'NO_FILE', 'Send the document as "file".');
    const type = engine.sniff(req.file.buffer);
    if (!type) return fail(res, 415, 'UNSUPPORTED', 'Send a PDF or an image (PNG, JPEG, TIFF, BMP, GIF).');
    const profile = String(req.body.profile || 'none');
    if (!extract.PROFILES.includes(profile)) return fail(res, 400, 'BAD_PROFILE', `Profile must be one of: ${extract.PROFILES.join(', ')}.`);
    const lang = String(req.body.lang || config.languages);
    if (!/^[a-z_]{3,10}(\+[a-z_]{3,10}){0,3}$/i.test(lang)) return fail(res, 400, 'BAD_LANGUAGE', 'Language codes look like "eng" or "eng+fil".');
    if (store.queuedCount(req.tenant) >= config.maxQueuedPerTenant) return fail(res, 429, 'BUSY', 'Too many documents waiting; try again shortly.');

    const id = store.create({
      tenant: req.tenant, profile, ref: String(req.body.ref || '').slice(0, 100) || null,
      fileName: path.basename(String(req.file.originalname || 'document')).slice(0, 200), mime: type.mime, size: req.file.size, language: lang
    });
    fs.writeFileSync(path.join(store.jobDir(req.tenant, id), `input.${type.ext}`), req.file.buffer);
    queue.pump();

    // ?wait=N: hold the answer up to N seconds (max 60) so a form can fill in without polling.
    const wait = Math.min(60, Math.max(0, Number(req.query.wait) || 0)) * 1000;
    const until = Date.now() + wait;
    let job = store.get(req.tenant, id);
    while (wait && ['queued', 'running'].includes(job.status) && Date.now() < until) {
      await new Promise((r) => setTimeout(r, 400));
      job = store.get(req.tenant, id);
    }
    return res.status(job.status === 'done' || job.status === 'failed' ? 200 : 202).json({ success: true, data: view(job) });
  });
});

/** The job, only for its own company. */
function own(req, res, next) {
  const job = store.get(req.tenant, req.params.id);
  if (!job) return fail(res, 404, 'NOT_FOUND', 'No such job for this company (it may have expired).');
  req.job = job;
  return next();
}
const ready = (req, res, next) => (req.job.status === 'done' ? next() : fail(res, 409, 'NOT_READY', `The job is ${req.job.status}.`));
const file = (req, name) => path.join(store.jobDir(req.tenant, req.job.id), name);

app.get('/v1/jobs/:id', auth, own, (req, res) => res.json({ success: true, data: view(req.job) }));
app.get('/v1/jobs/:id/text', auth, own, ready, (req, res) => {
  res.type('text/plain; charset=utf-8').send(fs.existsSync(file(req, 'text.txt')) ? fs.readFileSync(file(req, 'text.txt'), 'utf8') : '');
});
app.get('/v1/jobs/:id/json', auth, own, ready, (req, res) => {
  const result = JSON.parse(fs.readFileSync(file(req, 'result.json'), 'utf8'));
  const text = fs.existsSync(file(req, 'text.txt')) ? fs.readFileSync(file(req, 'text.txt'), 'utf8') : '';
  res.json({ success: true, data: { ...view(req.job), text, words: result.words } });
});
app.get('/v1/jobs/:id/pdf', auth, own, ready, (req, res) => {
  const p = file(req, 'searchable.pdf');
  if (!fs.existsSync(p)) return fail(res, 404, 'NO_PDF', 'No searchable PDF for this job.');
  const name = (req.job.file_name || 'document').replace(/\.[^.]+$/, '').replace(/[^\w.-]+/g, '_');
  res.type('application/pdf').set('Content-Disposition', `attachment; filename="${name}-searchable.pdf"`);
  return fs.createReadStream(p).pipe(res);
});
app.delete('/v1/jobs/:id', auth, own, (req, res) => {
  store.remove(req.tenant, req.job.id);
  res.json({ success: true, data: { id: req.job.id, deleted: true } });
});
app.get('/v1/info', auth, (req, res) => res.json({
  success: true,
  data: {
    tenant: req.tenant, profiles: extract.PROFILES, languages: config.languages,
    limits: { max_mb: config.maxBytes / 1048576, max_pages: config.maxPages, retention_hours: config.retentionHours, job_timeout_s: config.jobTimeoutMs / 1000 },
    queue: { ...queue.stats(), waiting: store.queuedCount(req.tenant) }
  }
}));

app.use((err, _req, res, _next) => { console.error('[lens] error:', err); fail(res, 500, 'ERROR', 'Something went wrong.'); });

if (require.main === module) {
  if (!config.tenants.size) console.warn('[lens] OCR_TENANTS is empty: every request will be refused.');
  queue.start();
  app.listen(config.port, () => console.log(`[lens] listening on ${config.port}; ${config.tenants.size} company key(s); concurrency ${config.concurrency}`));
}

module.exports = app;
