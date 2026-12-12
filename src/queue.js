'use strict';

/**
 * Background processing: up to OCR_CONCURRENCY jobs at a time, oldest first, each with a time limit.
 * Jobs survive a restart (they are in the database); expired jobs are cleaned up hourly.
 */
const fs = require('fs');
const path = require('path');
const config = require('./config');
const store = require('./store');
const engine = require('./engine');
const extract = require('./extract');

let running = 0;
let timer = null;

async function work(job) {
  const dir = store.jobDir(job.tenant, job.id);
  try {
    const input = fs.readdirSync(dir).find((f) => f.startsWith('input.'));
    if (!input) throw new Error('The uploaded file is missing.');
    const result = await engine.processFile(dir, input, { language: job.language || config.languages });
    const fields = extract.run(job.profile, result.text);
    fs.writeFileSync(path.join(dir, 'result.json'), JSON.stringify({ method: result.method, pages: result.pages, fields, words: result.words }));
    store.finish(job.id, { pages: result.pages, method: result.method, fields });
    console.log(`[lens] ${job.tenant}/${job.id} done (${result.method}, ${result.pages} page(s))`);
  } catch (err) {
    store.fail(job.id, err.message);
    console.error(`[lens] ${job.tenant}/${job.id} failed: ${err.message}`);
  }
}

function pump() {
  while (running < config.concurrency) {
    const job = store.claimNext();
    if (!job) return;
    running += 1;
    work(job).finally(() => { running -= 1; setImmediate(pump); });
  }
}

function start() {
  const back = store.recover();
  if (back) console.log(`[lens] ${back} job(s) put back in the queue after a restart`);
  timer = setInterval(pump, 1000);
  timer.unref();
  const purge = () => { const n = store.purgeExpired(); if (n) console.log(`[lens] removed ${n} expired job(s)`); };
  purge();
  setInterval(purge, 3600 * 1000).unref();
}

const stats = () => ({ running, concurrency: config.concurrency });

module.exports = { start, pump, stats };
