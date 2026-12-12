'use strict';

/**
 * Turning a file into text.
 *   - a PDF that already has a real text layer: its text is read directly (pdftotext); no OCR, and
 *     the searchable PDF is the original itself;
 *   - anything else (scans, photos, screenshots, image-only PDFs): TrulyFreeOCR (Tesseract) makes a
 *     searchable PDF, the plain text and the word boxes.
 * The uploaded file is never changed: outputs are written next to it.
 */
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const config = require('./config');

const TYPES = [
  { mime: 'application/pdf', ext: 'pdf', test: (b) => b.subarray(0, 5).toString('latin1') === '%PDF-' },
  { mime: 'image/png', ext: 'png', test: (b) => b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) },
  { mime: 'image/jpeg', ext: 'jpg', test: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  { mime: 'image/tiff', ext: 'tif', test: (b) => ['49492a00', '4d4d002a'].includes(b.subarray(0, 4).toString('hex')) },
  { mime: 'image/bmp', ext: 'bmp', test: (b) => b.subarray(0, 2).toString('latin1') === 'BM' },
  { mime: 'image/gif', ext: 'gif', test: (b) => ['GIF87a', 'GIF89a'].includes(b.subarray(0, 6).toString('latin1')) }
];

/** The file's real type from its first bytes (the name and the browser's word are not trusted). */
function sniff(buffer) {
  return TYPES.find((t) => t.test(buffer)) || null;
}

class EngineError extends Error {}

/** Run a program; resolves { stdout, stderr }; rejects on a non-zero exit or the time limit. */
function run(cmd, args, { cwd, timeoutMs = config.jobTimeoutMs } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { cwd, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => { if (stdout.length < 5e6) stdout += d; });
    child.stderr.on('data', (d) => { if (stderr.length < 2e5) stderr += d; });
    const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new EngineError(`Took longer than ${Math.round(timeoutMs / 1000)}s.`)); }, timeoutMs);
    child.on('error', (err) => { clearTimeout(timer); reject(new EngineError(`${path.basename(cmd)} could not start: ${err.message}`)); });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code === 0) resolve({ stdout, stderr });
      else reject(new EngineError(`${path.basename(cmd)} failed (${code}): ${(stderr || stdout).trim().split('\n').slice(-3).join(' ').slice(0, 300)}`));
    });
  });
}

async function pdfPages(file) {
  const { stdout } = await run('pdfinfo', [file], { timeoutMs: 30000 });
  const m = stdout.match(/^Pages:\s+(\d+)/m);
  return m ? Number(m[1]) : null;
}

/** The PDF's own text, when every page has enough of it to count as a real text layer. */
async function textLayer(file, pages) {
  const { stdout } = await run('pdftotext', ['-layout', '-enc', 'UTF-8', file, '-'], { timeoutMs: 60000 });
  const perPage = stdout.split('\f').slice(0, pages || undefined);
  const readable = perPage.length > 0 && perPage.every((p) => p.replace(/\s+/g, '').length >= config.textLayerMinChars);
  return readable ? stdout.replace(/\f/g, '\n\f\n').trim() : null;
}

/**
 * Text with its lines back, from the word boxes ([{ page, words: [{ word, x1, y1, x2, y2 }] }]):
 * words whose vertical middles are close form a line, read left to right; a wide gap becomes
 * extra spaces so columns ("TOTAL      2,700.00") stay apart. Pages are separated by a form feed.
 */
function layoutText(pagesWords) {
  if (!Array.isArray(pagesWords) || !pagesWords.length) return null;
  const pagesOut = [];
  for (const p of pagesWords) {
    const ws = (p.words || []).filter((w) => w && String(w.word || '').trim()).map((w) => ({ ...w, cy: (w.y1 + w.y2) / 2, h: Math.max(1, w.y2 - w.y1) }));
    if (!ws.length) { pagesOut.push(''); continue; }
    const hs = ws.map((w) => w.h).sort((a, b) => a - b);
    const mid = hs[Math.floor(hs.length / 2)];
    ws.sort((a, b) => a.cy - b.cy || a.x1 - b.x1);
    const rows = [];
    for (const w of ws) {
      const row = rows[rows.length - 1];
      if (row && Math.abs(w.cy - row.cy) <= mid * 0.6) { row.words.push(w); row.cy = (row.cy * (row.words.length - 1) + w.cy) / row.words.length; } else rows.push({ cy: w.cy, words: [w] });
    }
    const charW = mid * 0.55; // a rough character width from the text height
    pagesOut.push(rows.map((r) => {
      r.words.sort((a, b) => a.x1 - b.x1);
      let line = '';
      let end = null;
      for (const w of r.words) {
        if (end !== null) { const gap = (w.x1 - end) / charW; line += gap > 2.5 ? ' '.repeat(Math.min(Math.round(gap), 12)) : ' '; }
        line += w.word;
        end = w.x2;
      }
      return line;
    }).join('\n'));
  }
  return pagesOut.join('\n\f\n');
}

/**
 * Process one job's input. Returns { method, pages, text, words } and leaves text.txt,
 * words.json (OCR only) and searchable.pdf in `dir`.
 */
async function processFile(dir, inputName, { language = config.languages } = {}) {
  const input = path.join(dir, inputName);
  const isPdf = inputName.endsWith('.pdf');
  let pages = 1;
  if (isPdf) {
    pages = await pdfPages(input);
    if (pages && pages > config.maxPages) throw new EngineError(`The PDF has ${pages} pages; the limit is ${config.maxPages}.`);
    const own = await textLayer(input, pages);
    if (own) {
      fs.writeFileSync(path.join(dir, 'text.txt'), own);
      fs.copyFileSync(input, path.join(dir, 'searchable.pdf'));
      return { method: 'text_layer', pages, text: own, words: null };
    }
  }
  const out = path.join(dir, 'searchable.pdf');
  const txt = path.join(dir, 'text.txt');
  const boxes = path.join(dir, 'words.json');
  const args = [
    `-Xmx${config.heap}`, '-jar', config.jar, input, '-o', out,
    '--txt-output', txt, '--bbox-output', boxes,
    '--tesseract-path', config.tesseract,
    '--lang', language,
    '--dpi', String(config.dpi),
    '--threads', '1',
    // Keep the page images as they are (no MRC re-compression): the searchable PDF looks like the original.
    '--no-mrc'
  ];
  if (config.tessdata) args.push('--tessdata-dir', config.tessdata);
  const settings = path.join(config.engineDir, 'settings.jsonc');
  if (fs.existsSync(settings)) args.push('--settings', settings);
  // The engine writes its scratch files under ./temp: run it in the job's own folder (per job, per company).
  try {
    await run(config.java, args, { cwd: dir });
  } finally {
    fs.rmSync(path.join(dir, 'temp'), { recursive: true, force: true });
  }
  let words = null;
  try { words = JSON.parse(fs.readFileSync(boxes, 'utf8')); } catch { words = null; }
  // The engine's own text puts a page on one line; rebuild the lines from where the words sit.
  const laid = words ? layoutText(words) : null;
  const text = laid || (fs.existsSync(txt) ? fs.readFileSync(txt, 'utf8') : '');
  if (laid) fs.writeFileSync(txt, laid);
  return { method: 'ocr', pages: Array.isArray(words) ? words.length : pages, text, words };
}

module.exports = { sniff, processFile, layoutText, EngineError, TYPES };
