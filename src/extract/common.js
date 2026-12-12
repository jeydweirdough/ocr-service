'use strict';

/**
 * Shared helpers for reading fields out of OCR text (Philippine documents: ₱/PHP/P amounts,
 * MM/DD/YYYY dates, 000-000-000-000 TINs). Pure functions; each field comes back as
 *   { value, confidence (0..1), source (the line it came from) }
 * so the form can mark low-confidence values for a second look. Nothing is ever guessed silently:
 * a field not found is simply absent.
 */

const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12 };
const LABELED = 0.85;
const PATTERN = 0.6;
const GUESS = 0.4;

/** Lines of text, trimmed, with runs of spaces collapsed; empty lines dropped. */
function lines(text) {
  return String(text || '').replace(/\r/g, '').split('\n').map((l) => l.replace(/[ \t]+/g, ' ').trim()).filter(Boolean);
}

const field = (value, confidence, source) => (value === null || value === undefined || value === '' ? null : { value, confidence, source: source ? String(source).slice(0, 200) : null });

// ─── Amounts ────────────────────────────────────────────────────────────────
// "₱1,234.50", "PHP 1234.50", "P1,234.50" (OCR often reads ₱ as P), "1 234.50"
const AMOUNT_RE = /(?:₱|PHP|Php|P(?=\s?\d))?\s?(\d{1,3}(?:[,\s]\d{3})+(?:\.\d{1,2})?|\d+\.\d{2}|\d{1,9})(?!\d)/g;

/** Every amount on a line, as numbers (in order). Bare small integers are skipped unless `whole`. */
function amountsIn(line, { whole = false } = {}) {
  const out = [];
  for (const m of String(line).matchAll(AMOUNT_RE)) {
    const raw = m[1];
    const hasCents = /\.\d{1,2}$/.test(raw);
    const hasSep = /[,\s]\d{3}/.test(raw);
    if (!whole && !hasCents && !hasSep && !/₱|PHP|Php|P\s?$/.test(m[0].slice(0, m[0].indexOf(raw)))) continue;
    const n = Number(raw.replace(/[,\s]/g, ''));
    if (Number.isFinite(n) && n > 0) out.push(n);
  }
  return out;
}
const money = (n) => (Number.isFinite(n) ? n.toFixed(2) : null);

// ─── Dates ──────────────────────────────────────────────────────────────────
const pad = (n) => String(n).padStart(2, '0');
function ymd(y, m, d) {
  if (y < 100) y += 2000;
  if (m < 1 || m > 12 || d < 1 || d > 31 || y < 1950 || y > 2100) return null;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCMonth() === m - 1 ? `${y}-${pad(m)}-${pad(d)}` : null;
}

/** Dates on a line, as YYYY-MM-DD. Numeric dates are read month first (Philippine usage). */
function datesIn(line) {
  const s = String(line);
  const out = [];
  for (const m of s.matchAll(/\b(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})\b/g)) out.push(ymd(+m[1], +m[2], +m[3]));
  for (const m of s.matchAll(/\b(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})\b/g)) {
    out.push(ymd(+m[3], +m[1], +m[2]) || ymd(+m[3], +m[2], +m[1]));
  }
  for (const m of s.matchAll(/\b([A-Za-z]{3,9})\.?\s+(\d{1,2}),?\s+(\d{4})\b/g)) {
    const mo = MONTHS[m[1].slice(0, 4).toLowerCase()] || MONTHS[m[1].slice(0, 3).toLowerCase()];
    if (mo) out.push(ymd(+m[3], mo, +m[2]));
  }
  for (const m of s.matchAll(/\b(\d{1,2})[\s-]+([A-Za-z]{3,9})\.?[\s-,]+(\d{2,4})\b/g)) {
    const mo = MONTHS[m[2].slice(0, 4).toLowerCase()] || MONTHS[m[2].slice(0, 3).toLowerCase()];
    if (mo) out.push(ymd(+m[3], mo, +m[1]));
  }
  return out.filter(Boolean);
}

// ─── Identifiers ────────────────────────────────────────────────────────────
/** A Philippine TIN: 000-000-000 with an optional 3–5 digit branch code. */
function tinIn(line) {
  const m = String(line).match(/\b(\d{3})[-\s]?(\d{3})[-\s]?(\d{3})(?:[-\s]?(\d{3,5}))?\b/);
  return m ? [m[1], m[2], m[3], m[4]].filter(Boolean).join('-') : null;
}

/**
 * The value after a label on the same line ("OR No.: 12345"), or on the next line when the label
 * stands alone. `labels`: regexes; `read(text)` turns the text after the label into a value or null.
 */
function afterLabel(ls, labels, read, { nextLines = 1 } = {}) {
  for (let i = 0; i < ls.length; i += 1) {
    for (const re of labels) {
      const m = ls[i].match(re);
      if (!m) continue;
      const rest = ls[i].slice(m.index + m[0].length).replace(/^[\s:#.\-–=]+/, '');
      // "Apelyido / Last Name": the rest of a bilingual label is not a value (dates like 12/07 have no spaces).
      const labelOnly = /(^|\s)\/(\s|$)/.test(rest) || /^\//.test(rest);
      const same = rest && !labelOnly ? read(rest) : null;
      if (same !== null && same !== undefined) return { value: same, source: ls[i] };
      for (let j = 1; j <= nextLines && i + j < ls.length; j += 1) {
        const v = read(ls[i + j]);
        if (v !== null && v !== undefined) return { value: v, source: `${ls[i]} / ${ls[i + j]}` };
      }
    }
  }
  return null;
}

const firstDate = (ls) => {
  for (const l of ls) { const d = datesIn(l)[0]; if (d) return { value: d, source: l }; }
  return null;
};

/** A readable name/text value: letters present, not just a label or punctuation. */
function textValue(s, { min = 2, max = 120 } = {}) {
  const v = String(s || '').replace(/^[\s:#.\-–=]+|[\s:.\-–=]+$/g, '').trim();
  if (v.length < min || v.length > max || !/[A-Za-zÑñ]{2}/.test(v)) return null;
  return v;
}

module.exports = { lines, field, amountsIn, money, datesIn, tinIn, afterLabel, firstDate, textValue, LABELED, PATTERN, GUESS };
