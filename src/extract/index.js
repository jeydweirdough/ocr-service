'use strict';

/**
 * Field extraction by document type ("profile"). Each profile reads OCR text and returns
 * { fieldName: { value, confidence, source } }. Apps fill their forms from these and the person
 * can change anything. Add a profile = add a file here and list it in PROFILES.
 */
const C = require('./common');

// ─── receipt: an official receipt / sales invoice (MKTG liquidation, reimbursement) ───────────
function receipt(text) {
  const ls = C.lines(text);
  const out = {};
  const totalLabels = [/total\s*amount\s*due/i, /amount\s*due/i, /grand\s*total/i, /total\s*amount/i, /total\s*sales/i, /(^|\s)total(?!\s*(items?|qty|quantity|vat|discount))/i];
  for (const re of totalLabels) {
    const hit = C.afterLabel(ls, [re], (s) => { const a = C.amountsIn(s, { whole: true }); return a.length ? a[a.length - 1] : null; });
    if (hit) { out.total_amount = C.field(C.money(hit.value), C.LABELED, hit.source); break; }
  }
  if (!out.total_amount) {
    const all = ls.flatMap((l) => C.amountsIn(l).map((n) => ({ n, l })));
    const max = all.sort((a, b) => b.n - a.n)[0];
    if (max) out.total_amount = C.field(C.money(max.n), C.GUESS, max.l);
  }
  const vat = C.afterLabel(ls, [/(12%\s*)?vat\s*(amount)?(?!\s*(able|exempt|reg|zero|sales))/i], (s) => { const a = C.amountsIn(s); return a.length ? a[a.length - 1] : null; });
  if (vat) out.vat_amount = C.field(C.money(vat.value), C.PATTERN, vat.source);
  const no = C.afterLabel(ls, [/(official\s*receipt|o\.?\s?r\.?|sales\s*invoice|s\.?\s?i\.?|charge\s*invoice|invoice|receipt)\s*(no\.?|number|#)/i],
    (s) => { const m = s.match(/^[A-Z]{0,4}[-\s]?\d[\dA-Z-]{2,19}/i); return m ? m[0].replace(/\s/g, '') : null; });
  if (no) out.receipt_number = C.field(no.value, C.LABELED, no.source);
  const tin = C.afterLabel(ls, [/\btin\b|vat\s*reg(istered)?\s*tin|vat\s*reg\.?/i], C.tinIn);
  if (tin) out.tin = C.field(tin.value, C.LABELED, tin.source);
  const date = C.afterLabel(ls, [/\bdate\b/i], (s) => C.datesIn(s)[0] || null) || C.firstDate(ls);
  if (date) out.date = C.field(date.value, /\bdate\b/i.test(date.source) ? C.LABELED : C.PATTERN, date.source);
  // The business name is usually the first real line at the top.
  const vendor = ls.slice(0, 6).find((l) => C.textValue(l, { min: 3 }) && !/\b(tin|vat|reg|receipt|invoice|tel|phone|address|official|no\.|date)\b/i.test(l));
  if (vendor) out.vendor = C.field(C.textValue(vendor), C.GUESS, vendor);
  return clean(out);
}

// ─── payment_proof: deposit slip, bank transfer / e-wallet screenshot ────────────────────────
const BANKS = [
  ['GCash', /g\s?cash/i], ['Maya', /\b(pay)?maya\b/i], ['BDO', /\bbdo\b|banco de oro/i], ['BPI', /\bbpi\b|bank of the philippine islands/i],
  ['Metrobank', /metro\s?bank/i], ['UnionBank', /union\s?bank/i], ['Landbank', /land\s?bank/i], ['Security Bank', /security\s?bank/i],
  ['RCBC', /\brcbc\b/i], ['PNB', /\bpnb\b|philippine national bank/i], ['China Bank', /china\s?bank/i], ['EastWest', /east\s?west/i],
  ['PSBank', /\bps\s?bank\b/i], ['AUB', /\baub\b|asia united/i], ['DBP', /\bdbp\b/i], ['InstaPay', /instapay/i], ['PESONet', /pesonet/i]
];
function paymentProof(text) {
  const ls = C.lines(text);
  const out = {};
  const amt = C.afterLabel(ls, [/amount\s*(sent|paid|transferred|deposited)?/i, /you\s*(sent|paid)/i, /total/i],
    (s) => { const a = C.amountsIn(s, { whole: true }); return a.length ? a[0] : null; });
  if (amt) out.amount = C.field(C.money(amt.value), C.LABELED, amt.source);
  else {
    const all = ls.flatMap((l) => C.amountsIn(l).map((n) => ({ n, l })));
    const max = all.sort((a, b) => b.n - a.n)[0];
    if (max) out.amount = C.field(C.money(max.n), C.GUESS, max.l);
  }
  const ref = C.afterLabel(ls, [/ref(erence)?\.?\s*(no\.?|number|#|code)?/i, /transaction\s*(id|no\.?|number|reference)/i, /trace\s*no/i, /confirmation\s*(no|number)/i],
    (s) => { const m = s.match(/[A-Z0-9][A-Z0-9 -]{4,29}/i); const v = m ? m[0].replace(/\s+/g, '') : null; return v && /\d/.test(v) ? v : null; });
  if (ref) out.reference_number = C.field(ref.value, C.LABELED, ref.source);
  const date = C.afterLabel(ls, [/date|transaction\s*date|posted/i], (s) => C.datesIn(s)[0] || null) || C.firstDate(ls);
  if (date) out.date = C.field(date.value, C.PATTERN, date.source);
  const joined = ls.join('\n');
  const bank = BANKS.find(([, re]) => re.test(joined));
  if (bank) out.bank = C.field(bank[0], C.PATTERN, ls.find((l) => bank[1].test(l)));
  const to = C.afterLabel(ls, [/^(send\s*to|sent\s*to|to|recipient|beneficiary|account\s*name)\b/i], (s) => C.textValue(s, { min: 3, max: 80 }));
  if (to) out.recipient = C.field(to.value, C.GUESS, to.source);
  const from = C.afterLabel(ls, [/^(from|sender|depositor)\b/i], (s) => C.textValue(s, { min: 3, max: 80 }));
  if (from) out.sender = C.field(from.value, C.GUESS, from.source);
  return clean(out);
}

// ─── customer: ID, business permit, BIR form, prescription header → a new customer ──────────
function customer(text) {
  const ls = C.lines(text);
  const out = {};
  const pick = (labels, opts) => C.afterLabel(ls, labels, (s) => C.textValue(s, opts));
  const biz = pick([/(business|trade|registered|company)\s*name/i, /name\s*of\s*(business|establishment|hospital|clinic)/i], { min: 3, max: 150 });
  const last = pick([/last\s*name|surname|apelyido/i], { max: 60 });
  const first = pick([/(first|given)\s*names?|pangalan/i], { max: 80 });
  const middle = pick([/middle\s*name|gitnang/i], { max: 60 });
  if (biz) out.name = C.field(biz.value, C.LABELED, biz.source);
  else if (last && first) out.name = C.field([first.value, middle && middle.value, last.value].filter(Boolean).join(' '), C.LABELED, `${first.source} / ${last.source}`);
  else {
    const name = pick([/^(name|patient|patient'?s?\s*name|pangalan)\b/i], { min: 3, max: 100 });
    if (name) out.name = C.field(name.value, C.PATTERN, name.source);
  }
  const addr = C.afterLabel(ls, [/address|tirahan|location/i], (s) => C.textValue(s, { min: 5, max: 250 }), { nextLines: 1 });
  if (addr) out.address = C.field(addr.value, C.LABELED, addr.source);
  const tin = C.afterLabel(ls, [/\btin\b|taxpayer\s*identification/i], C.tinIn);
  if (tin) out.tin = C.field(tin.value, C.LABELED, tin.source);
  const phone = ls.map((l) => ({ l, m: l.match(/(\+?63|0)9\d{2}[\s-]?\d{3}[\s-]?\d{4}\b|\(0\d{1,2}\)\s?\d{3,4}[\s-]?\d{4}/) })).find((x) => x.m);
  if (phone) out.phone = C.field(phone.m[0].replace(/[\s-]/g, ''), C.PATTERN, phone.l);
  const email = ls.map((l) => ({ l, m: l.match(/[\w.+-]+@[\w-]+\.[\w.-]+/) })).find((x) => x.m);
  if (email) out.email = C.field(email.m[0].toLowerCase(), C.PATTERN, email.l);
  const idNo = C.afterLabel(ls, [/(id|license|licence|permit|prc|crn|psn|philsys|umid|sss|gsis)(\s*card)?\s*(no\.?|number|#)/i],
    (s) => { const m = s.match(/[A-Z0-9][A-Z0-9-]{3,24}/i); return m && /\d/.test(m[0]) ? m[0] : null; });
  if (idNo) out.id_number = C.field(idNo.value, C.LABELED, idNo.source);
  const birth = C.afterLabel(ls, [/birth|kapanganakan|dob/i], (s) => C.datesIn(s)[0] || null);
  if (birth) out.birth_date = C.field(birth.value, C.LABELED, birth.source);
  return clean(out);
}

// ─── order: a purchase order or prescription → items to match against the catalogue ─────────
const UNIT = '(?:pcs?|pieces?|box(?:es)?|bxs?|bot(?:tle)?s?|btls?|tabs?|tablets?|caps?|capsules?|vials?|amps?|ampoules?|units?|packs?|sachets?|x)';
function order(text) {
  const ls = C.lines(text);
  const out = {};
  const po = C.afterLabel(ls, [/(p\.?\s?o\.?|purchase\s*order)\s*(no\.?|number|#)/i], (s) => { const m = s.match(/[A-Z0-9][A-Z0-9-]{2,24}/i); return m ? m[0] : null; });
  if (po) out.po_number = C.field(po.value, C.LABELED, po.source);
  const date = C.afterLabel(ls, [/\bdate\b/i], (s) => C.datesIn(s)[0] || null) || C.firstDate(ls);
  if (date) out.date = C.field(date.value, C.PATTERN, date.source);
  const cust = C.afterLabel(ls, [/(customer|hospital|clinic|ship\s*to|bill\s*to|deliver\s*to|patient)\s*(name)?/i], (s) => C.textValue(s, { min: 3, max: 120 }));
  if (cust) out.customer = C.field(cust.value, C.PATTERN, cust.source);
  const items = [];
  const lead = new RegExp(`^(\\d{1,5})\\s*${UNIT}?\\.?\\s+(.{3,}?)\\s*$`, 'i');           // "10 box Amoxicillin 500mg"
  const tail = new RegExp(`^(.{3,}?)\\s+(?:#|qty[:.]?|x)\\s*(\\d{1,5})\\s*${UNIT}?\\.?$`, 'i'); // "Amoxicillin 500mg cap #30"
  const trail = new RegExp(`^(.{3,}?)\\s+(\\d{1,5})\\s*${UNIT}\\.?$`, 'i');                    // "Amoxicillin 500mg 30 caps"
  for (const l of ls) {
    if (/^(sig|take|instructions?|total|subtotal|date|p\.?o\.?|tin|address)\b/i.test(l)) continue;
    let m = l.match(tail);
    if (m) { items.push({ description: m[1].trim(), qty: Number(m[2]), line: l }); continue; }
    m = l.match(lead);
    if (m && /[a-z]{3}/i.test(m[2])) { items.push({ description: m[2].trim(), qty: Number(m[1]), line: l }); continue; }
    m = l.match(trail);
    if (m && /[a-z]{3}/i.test(m[1])) items.push({ description: m[1].trim(), qty: Number(m[2]), line: l });
  }
  if (items.length) out.items = { value: items.slice(0, 50), confidence: C.GUESS, source: null };
  return clean(out);
}

const clean = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v));

const PROFILES = { none: () => ({}), receipt, payment_proof: paymentProof, customer, order };

/** Fields for `profile` from `text` ({} for an unknown profile or no text). */
function run(profile, text) {
  const fn = PROFILES[profile] || PROFILES.none;
  try { return fn(text || ''); } catch (err) { return { _error: { value: err.message, confidence: 0, source: null } }; }
}

module.exports = { run, PROFILES: Object.keys(PROFILES) };
