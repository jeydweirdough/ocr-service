'use strict';

/**
 * Settings, all from the environment (Coolify). Nothing here is a secret except the tenant keys,
 * which are stored only as SHA-256 hashes: OCR_TENANTS="getmeds:<sha256 hex>,2mg:<sha256 hex>".
 * Make a key's hash with `npm run hash-key -- <key>`.
 */
const num = (v, d) => (v === undefined || v === '' || Number.isNaN(Number(v)) ? d : Number(v));

function tenants(raw) {
  const out = new Map(); // hash -> tenant id
  for (const part of String(raw || '').split(',').map((s) => s.trim()).filter(Boolean)) {
    const [id, hash] = part.split(':').map((s) => s.trim());
    if (!/^[a-z0-9_-]{2,40}$/i.test(id || '') || !/^[a-f0-9]{64}$/i.test(hash || '')) {
      throw new Error(`OCR_TENANTS: "${part}" should be "<tenant>:<sha256 hex of its key>"`);
    }
    out.set(hash.toLowerCase(), id.toLowerCase());
  }
  return out;
}

const config = {
  port: num(process.env.PORT, 8080),
  dataDir: process.env.OCR_DATA_DIR || './data',
  tenants: tenants(process.env.OCR_TENANTS),
  // Engine
  java: process.env.OCR_JAVA || 'java',
  jar: process.env.OCR_JAR || './trulyfreeocr.jar',
  engineDir: process.env.OCR_ENGINE_DIR || '/opt/trulyfreeocr',
  tesseract: process.env.OCR_TESSERACT || 'tesseract',
  tessdata: process.env.OCR_TESSDATA || '',
  languages: process.env.OCR_LANGUAGES || 'eng',
  heap: process.env.OCR_JAVA_HEAP || '1g',
  dpi: num(process.env.OCR_DPI, 300),
  // Resources
  concurrency: Math.max(1, num(process.env.OCR_CONCURRENCY, 2)),
  jobTimeoutMs: num(process.env.OCR_JOB_TIMEOUT_MS, 5 * 60 * 1000),
  maxBytes: num(process.env.OCR_MAX_MB, 20) * 1024 * 1024,
  maxPages: num(process.env.OCR_MAX_PAGES, 30),
  maxQueuedPerTenant: num(process.env.OCR_MAX_QUEUED_PER_TENANT, 25),
  retentionHours: num(process.env.OCR_RETENTION_HOURS, 24),
  // A PDF page with at least this many characters of real text is taken as already readable.
  textLayerMinChars: num(process.env.OCR_TEXT_LAYER_MIN_CHARS, 40)
};

module.exports = config;
