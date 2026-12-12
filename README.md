# Bishnoi Lens

The shared OCR service (document reader) for Bishnoi One apps.

One OCR service for every Bishnoi One app (Getmeds Hub, Bishnoi One V2, …). Send it a scan, a phone
photo, a screenshot or a PDF; get back the text, a searchable PDF and the fields a form needs
(amount, date, OR number, TIN, name, address, order lines…). People still check and edit every
field: OCR only saves typing.

- **Engine:** [TrulyFreeOCR](https://github.com/msmarkgu/TrulyFreeOCR) (Apache-2.0) with Tesseract,
  pinned to one commit in the `Dockerfile`. CPU only, fully offline, no paid APIs.
- **PDFs that already have text** are read directly (no OCR); only image-only pages are OCR'd.
- **Originals are never changed.** Outputs are written next to the upload and removed after
  `OCR_RETENTION_HOURS` (or at once with `DELETE`).
- **Per-company isolation:** each company has its own key; every job and file is stored and read
  under that company only. Apps call this service from their **backend**, after their own
  permission checks; people never reach it directly.

## API

All `/v1` calls need `Authorization: Bearer <company key>`.

| Method | Path | |
|---|---|---|
| `POST` | `/v1/jobs` | multipart: `file` (PDF, PNG, JPEG, TIFF, BMP, GIF), `profile`, optional `ref` (your id), `lang` (`eng`, `eng+fil`). `?wait=N` holds the answer up to N s (max 60). |
| `GET` | `/v1/jobs/:id` | `status`: `queued` / `running` / `done` / `failed`, `fields`, `error` |
| `GET` | `/v1/jobs/:id/text` | plain text, lines kept |
| `GET` | `/v1/jobs/:id/json` | method, pages, fields, word boxes (with confidence), text |
| `GET` | `/v1/jobs/:id/pdf` | searchable PDF (selectable, copyable text over the original page images) |
| `DELETE` | `/v1/jobs/:id` | remove now |
| `GET` | `/v1/info` | profiles, languages, limits, queue |
| `GET` | `/health` | no key |

Each field: `{ "value": "2700.00", "confidence": 0.85, "source": "TOTAL AMOUNT DUE P 2,700.00" }`.
Confidence: 0.85 found next to its label, 0.6 found by its pattern, 0.4 a best guess (show it for a
second look). A field not found is left out; nothing is invented.

### Profiles

| Profile | For | Fields |
|---|---|---|
| `receipt` | OR / sales invoice (liquidation, reimbursement) | `total_amount`, `vat_amount`, `receipt_number`, `tin`, `date`, `vendor` |
| `payment_proof` | deposit slip, bank / GCash / Maya screenshot | `amount`, `reference_number`, `date`, `bank`, `sender`, `recipient` |
| `customer` | ID, business permit, BIR form, Rx header | `name`, `address`, `tin`, `phone`, `email`, `id_number`, `birth_date` |
| `order` | purchase order, prescription | `po_number`, `date`, `customer`, `items` (`[{ qty, description, line }]`, match them to your own catalogue) |
| `none` | text and searchable PDF only | |

Add a profile: a function in `src/extract/index.js` plus a test in `test/extract.test.js`.

## Settings (environment)

| Variable | Default | |
|---|---|---|
| `OCR_TENANTS` | – | `getmeds:<sha256 of key>,gpi:<sha256 of key>`; make one with `npm run hash-key` |
| `OCR_LANGUAGES` | `eng` | Tesseract languages, e.g. `eng+fil` |
| `OCR_CONCURRENCY` | `2` | documents processed at once |
| `OCR_JOB_TIMEOUT_MS` | `300000` | per document |
| `OCR_MAX_MB` / `OCR_MAX_PAGES` | `20` / `30` | |
| `OCR_MAX_QUEUED_PER_TENANT` | `25` | more waiting → 429 |
| `OCR_RETENTION_HOURS` | `24` | |
| `OCR_JAVA_HEAP` | `1g` | per document |
| `OCR_DPI` | `300` | |

Data lives in the `/data` volume (SQLite job list + files). Jobs survive a restart.

## Deploy (Coolify)

Build from this repo's `Dockerfile`, mount a volume at `/data`, set `OCR_TENANTS`, and keep the
service **internal** (no public domain): apps reach it over the Docker network, e.g.
`http://bishnoi-lens:8080`. Give each app its own key.

## Develop

`npm test` runs the field-extraction tests (no OCR engine needed). The engine itself runs in the
Docker image (Java 21, Tesseract, poppler).
