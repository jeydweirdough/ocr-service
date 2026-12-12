'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const extract = require('../src/extract');
const C = require('../src/extract/common');

const v = (fields, k) => (fields[k] ? fields[k].value : undefined);

test('amounts and dates as written on Philippine documents', () => {
  assert.deepEqual(C.amountsIn('TOTAL  P 1,234.50'), [1234.5]);
  assert.deepEqual(C.amountsIn('Amount: ₱15,000.00 (VAT 1,607.14)'), [15000, 1607.14]);
  assert.deepEqual(C.amountsIn('Qty 3'), []); // a bare small number is not money
  assert.deepEqual(C.datesIn('Date: 12/07/2026'), ['2026-12-07']);
  assert.deepEqual(C.datesIn('Dec 7, 2026'), ['2026-12-07']);
  assert.deepEqual(C.datesIn('07-Dec-26'), ['2026-12-07']);
  assert.deepEqual(C.datesIn('25/12/2026'), ['2026-12-25']); // day first when month first is impossible
  assert.equal(C.tinIn('VAT REG TIN: 123-456-789-00000'), '123-456-789-00000');
});

test('receipt: total due, VAT, OR number, TIN, date, vendor', () => {
  const text = `
    MAX'S RESTAURANT
    Robinsons Galleria, Ortigas
    VAT REG TIN: 000-123-456-00012
    OFFICIAL RECEIPT No. 0045821
    Date: 12/05/2026  7:42 PM
    2 Chicken Meal        P 1,190.00
    VATable Sales            2,410.71
    12% VAT                    289.29
    TOTAL AMOUNT DUE      P 2,700.00
    Cash                    3,000.00
    Change                    300.00`;
  const f = extract.run('receipt', text);
  assert.equal(v(f, 'total_amount'), '2700.00');
  assert.equal(f.total_amount.confidence, C.LABELED);
  assert.equal(v(f, 'vat_amount'), '289.29');
  assert.equal(v(f, 'receipt_number'), '0045821');
  assert.equal(v(f, 'tin'), '000-123-456-00012');
  assert.equal(v(f, 'date'), '2026-12-05');
  assert.equal(v(f, 'vendor'), "MAX'S RESTAURANT");
});

test('receipt with no "total" label: the largest amount, marked as a guess', () => {
  const f = extract.run('receipt', 'Store\n1 item 150.00\n2 items 1,250.50\n');
  assert.equal(v(f, 'total_amount'), '1250.50');
  assert.equal(f.total_amount.confidence, C.GUESS);
});

test('payment proof: GCash screenshot', () => {
  const text = `
    GCash
    Sent via GCash
    Amount         PHP 5,000.00
    Send to        GETMEDS PHILIPPINES INC
    Ref No.        9012 345 678901
    Dec 6, 2026 3:15 PM`;
  const f = extract.run('payment_proof', text);
  assert.equal(v(f, 'amount'), '5000.00');
  assert.equal(v(f, 'reference_number'), '9012345678901');
  assert.equal(v(f, 'bank'), 'GCash');
  assert.equal(v(f, 'date'), '2026-12-06');
  assert.equal(v(f, 'recipient'), 'GETMEDS PHILIPPINES INC');
});

test('payment proof: BDO deposit slip', () => {
  const f = extract.run('payment_proof', 'BDO Unibank\nTransaction Date: 12/04/2026\nAmount Deposited 18,500.00\nReference Number: FT2612049931\nDepositor: Juan Dela Cruz');
  assert.equal(v(f, 'amount'), '18500.00');
  assert.equal(v(f, 'reference_number'), 'FT2612049931');
  assert.equal(v(f, 'bank'), 'BDO');
  assert.equal(v(f, 'sender'), 'Juan Dela Cruz');
});

test('customer: national ID layout (labels above values)', () => {
  const text = `
    REPUBLIKA NG PILIPINAS
    PhilSys Card Number: 1234-5678-9012-3456
    Apelyido / Last Name
    DELA CRUZ
    Mga Pangalan / Given Names
    JUAN
    Gitnang Apelyido / Middle Name
    SANTOS
    Petsa ng Kapanganakan / Date of Birth
    JANUARY 15, 1990
    Tirahan / Address
    123 Rizal St., Brgy. San Antonio, Pasig City`;
  const f = extract.run('customer', text);
  assert.equal(v(f, 'name'), 'JUAN SANTOS DELA CRUZ');
  assert.equal(v(f, 'birth_date'), '1990-01-15');
  assert.equal(v(f, 'address'), '123 Rizal St., Brgy. San Antonio, Pasig City');
  assert.equal(v(f, 'id_number'), '1234-5678-9012-3456');
});

test('customer: business permit with TIN and contact', () => {
  const f = extract.run('customer', 'BUSINESS PERMIT\nBusiness Name: ST. LUKE PHARMACY\nAddress: 45 Shaw Blvd, Mandaluyong\nTIN: 123-456-789-000\nContact: 0917 123 4567\nEmail: Orders@StLuke.ph');
  assert.equal(v(f, 'name'), 'ST. LUKE PHARMACY');
  assert.equal(v(f, 'address'), '45 Shaw Blvd, Mandaluyong');
  assert.equal(v(f, 'tin'), '123-456-789-000');
  assert.equal(v(f, 'phone'), '09171234567');
  assert.equal(v(f, 'email'), 'orders@stluke.ph');
});

test('order: purchase order lines and a prescription', () => {
  const po = extract.run('order', 'PURCHASE ORDER\nPO No.: PO-2026-0157\nDate: 12/08/2026\nHospital: Baguio General Hospital\n10 box Amoxicillin 500mg cap\n5 vials Ceftriaxone 1g\nTotal 25,000.00');
  assert.equal(v(po, 'po_number'), 'PO-2026-0157');
  assert.equal(v(po, 'customer'), 'Baguio General Hospital');
  assert.deepEqual(v(po, 'items').map((i) => [i.qty, i.description]), [[10, 'Amoxicillin 500mg cap'], [5, 'Ceftriaxone 1g']]);
  const rx = extract.run('order', 'Patient: Maria Santos\nRx\nAmlodipine 5mg tab #30\nSig: 1 tab once a day\nLosartan 50mg 30 tabs');
  assert.deepEqual(v(rx, 'items').map((i) => [i.qty, i.description]), [[30, 'Amlodipine 5mg tab'], [30, 'Losartan 50mg']]);
});

test('an unknown profile or empty text gives no fields', () => {
  assert.deepEqual(extract.run('nope', 'x'), {});
  assert.deepEqual(extract.run('receipt', ''), {});
});

test('OCR word boxes are put back into lines (the engine gives one line per page)', () => {
  const { layoutText } = require('../src/engine');
  const w = (word, x1, y1) => ({ word, x1, y1, x2: x1 + word.length * 16, y2: y1 + 30 });
  const page = [{ page: 1, words: [w('TOTAL', 100, 500), w('MAX’S', 168, 114), w('2,700.00', 900, 502), w('RESTAURANT', 262, 115), w('DUE', 192, 499)] }];
  const text = layoutText(page);
  assert.equal(text.split('\n')[0], 'MAX’S RESTAURANT');
  assert.match(text.split('\n')[1], /^TOTAL\s+DUE\s{2,}2,700\.00$/);
  const f = extract.run('receipt', text);
  assert.equal(f.total_amount.value, '2700.00');
  assert.equal(f.vendor.value, 'MAX’S RESTAURANT');
});
