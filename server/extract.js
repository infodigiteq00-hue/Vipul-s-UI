// Autofill: read an uploaded document (photo, scan, PDF, Word, text) and pull out values for one entity's form.
// Claude reads it when Anthropic credentials are set (ANTHROPIC_API_KEY or an `ant auth login` profile);
// otherwise, or if Claude is unreachable, local OCR (tesseract + pdftotext) with label matching.
// Nothing is saved here — the browser only fills the form for the user to review.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, writeFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inflateRawSync } from 'node:zlib';
import { entities } from '../shared/entities/index.js';
import { isStored } from '../shared/schema.js';
import { err } from './http.js';

const run = promisify(execFile);
const MODEL = 'claude-opus-5-5';
const IMAGE = /^image\/(png|jpe?g|gif|webp)$/;
const MAX = 20 * 1024 * 1024;

/** Fields a user types by hand: stored, editable, not calculated, not attachments. */
function fillable(e) {
  return Object.values(e.fields).filter(f => isStored(f) && !f.readonly && !f.hidden && !f.calc && !(f.type === 'ref' && f.filterBy));
}

/** Choices for ref fields so values resolve to real records (customers, vendors, users…). */
function refChoices(db, f) {
  const t = entities[f.ref];
  const where = Object.entries(f.where ?? {});
  return db.prepare(`SELECT id, COALESCE("${t.display}", code) label FROM "${t.name}"${where.length ? ` WHERE ${where.map(([k]) => `"${k}" = ?`).join(' AND ')}` : ''} ORDER BY id DESC LIMIT 300`)
    .all(...where.map(([, v]) => v));
}

// ---------- value clean-up shared by both engines
const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12 };
/** Indian-style dates first (dd/mm/yyyy), plus ISO and "10 Sep 2026" / "Sep 10, 2026". */
export function toDate(v) {
  const s = String(v ?? '').trim();
  let m = s.match(/(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/);
  if (m) return iso(+m[1], +m[2], +m[3]);
  m = s.match(/(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})/);
  if (m) return iso(+m[3] < 100 ? 2000 + +m[3] : +m[3], +m[2], +m[1]);
  m = s.match(/(\d{1,2})(?:st|nd|rd|th)?[\s-]+([a-z]{3,9})\.?,?[\s-]+(\d{2,4})/i) ?? s.match(/([a-z]{3,9})\.?\s+(\d{1,2}),?\s+(\d{4})/i);
  if (m) {
    const [d, mon, y] = /\d/.test(m[1]) ? [m[1], m[2], m[3]] : [m[2], m[1], m[3]];
    const mm = MONTHS[mon.toLowerCase().slice(0, mon.toLowerCase().startsWith('sept') ? 4 : 3)];
    if (mm) return iso(+y < 100 ? 2000 + +y : +y, mm, +d);
  }
  return null;
}
const iso = (y, m, d) => (m >= 1 && m <= 12 && d >= 1 && d <= 31 ? `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}` : null);
/** "₹ 4,54,300.00", "Rs. 12,000/-", "18%" → number */
export function toNumber(v) {
  if (typeof v === 'number') return v;
  const m = String(v ?? '').replace(/[,\s]/g, '').match(/-?\d+(\.\d+)?/);
  return m ? +m[0] : null;
}
const norm = s => String(s ?? '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

/** Coerce raw extracted values to each field's type; refs → { id, label }. Drops anything unusable. */
function clean(fields, raw, choices) {
  const out = {};
  for (const f of fields) {
    const v = raw[f.key];
    if (v == null || v === '') continue;
    let val = null;
    switch (f.type) {
      case 'date': val = toDate(v); break;
      case 'int': { const n = toNumber(v); val = n == null ? null : Math.round(n); break; }
      case 'number': case 'money': case 'percent': val = toNumber(v); break;
      case 'bool': val = /^(1|true|yes|y)$/i.test(String(v).trim()) ? 1 : /^(0|false|no|n)$/i.test(String(v).trim()) ? 0 : null; break;
      case 'enum': val = f.options.find(o => norm(o) === norm(v)) ?? f.options.find(o => norm(v).includes(norm(o)) || norm(o).includes(norm(v))) ?? null; break;
      case 'ref': {
        const list = choices[f.key] ?? [], n = norm(v);
        const hit = list.find(c => norm(c.label) === n) ?? list.find(c => n && (norm(c.label).includes(n) || n.includes(norm(c.label))));
        val = hit ? { id: hit.id, label: hit.label } : null;
        break;
      }
      default: val = String(v).trim().slice(0, 4000) || null;
    }
    if (val != null && !(typeof val === 'number' && !Number.isFinite(val))) out[f.key] = val;
  }
  return out;
}

// ---------- Claude engine
let client, checkedAt = 0;
async function claude() {
  if (client || Date.now() - checkedAt < 10 * 60e3) return client; // re-check missing credentials every 10 min
  checkedAt = Date.now();
  try {
    const { default: Anthropic } = await import('@anthropic-ai/sdk');
    const c = new Anthropic();
    // The client resolves env keys and `ant auth login` profiles lazily; probe once so "no credentials" falls back to local OCR.
    await c.models.retrieve(MODEL);
    client = c;
  } catch { client = null; }
  return client;
}

async function withClaude(c, e, fields, choices, file, text) {
  const props = {};
  for (const f of fields) {
    const numeric = ['int', 'number', 'money', 'percent'].includes(f.type);
    props[f.key] = { type: [numeric ? 'number' : 'string', 'null'], description: f.label + (f.help ? ` — ${f.help}` : '') };
  }
  const hints = fields.map(f => {
    if (f.type === 'enum') return `- ${f.key}: one of ${f.options.map(o => `"${o}"`).join(', ')}`;
    if (f.type === 'ref') return `- ${f.key}: the exact name from this list, or null: ${(choices[f.key] ?? []).map(c => `"${c.label}"`).join(', ') || '(empty)'}`;
    if (f.type === 'date') return `- ${f.key}: date as YYYY-MM-DD (documents use Indian day/month/year order)`;
    if (f.type === 'bool') return `- ${f.key}: "yes" or "no"`;
    if (['money', 'number', 'percent', 'int'].includes(f.type)) return `- ${f.key}: plain number, no currency symbol or commas${f.type === 'money' && /without gst|ex-gst|value without/i.test(f.label) ? ' (amount before GST)' : ''}`;
    return null;
  }).filter(Boolean).join('\n');
  const source = text != null
    ? { type: 'text', text: `<document>\n${text.slice(0, 200000)}\n</document>` }
    : IMAGE.test(file.mime)
      ? { type: 'image', source: { type: 'base64', media_type: file.mime === 'image/jpg' ? 'image/jpeg' : file.mime, data: file.data.toString('base64') } }
      : { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: file.data.toString('base64') } };
  const res = await c.beta.messages.create({
    model: MODEL,
    max_tokens: 16000,
    betas: ['server-side-fallback-2026-07-01'],
    fallbacks: 'default',
    output_config: { effort: 'low', format: { type: 'json_schema', schema: { type: 'object', additionalProperties: false, properties: props, required: Object.keys(props) } } },
    messages: [{
      role: 'user',
      content: [
        source,
        { type: 'text', text: `This is a business document (for example a purchase order, invoice, quotation, delivery challan, report or ID). Fill the "${e.label}" form from it.
Return only values that the document actually states; use null for anything not present — never guess or invent. Copy numbers and identifiers exactly.
Field rules:
${hints}` },
      ],
    }],
  });
  if (res.stop_reason === 'refusal') throw err(422, 'The document could not be read automatically');
  const block = res.content.find(b => b.type === 'text');
  return block ? JSON.parse(block.text) : {};
}

// ---------- local engine (offline)
async function ocr(file, dir) {
  if (file.text != null) return file.text;
  const src = join(dir, 'in');
  await writeFile(src, file.data);
  if (file.mime === 'application/pdf') {
    const { stdout } = await run('pdftotext', ['-layout', src, '-'], { maxBuffer: 50e6 }).catch(() => ({ stdout: '' }));
    if (stdout.trim().length > 40) return stdout;
    await run('pdftoppm', ['-r', '200', '-png', '-l', '5', src, join(dir, 'page')]); // scanned PDF → images → OCR
    const pages = (await readdir(dir)).filter(f => f.startsWith('page')).sort();
    let out = '';
    for (const p of pages) out += (await run('tesseract', [join(dir, p), '-', '--psm', '6'], { maxBuffer: 50e6 })).stdout + '\n';
    return out;
  }
  if (IMAGE.test(file.mime)) return (await run('tesseract', [src, '-', '--psm', '6'], { maxBuffer: 50e6 })).stdout;
  throw err(415, 'Upload an image, PDF, Word (.docx) or text file');
}

// Extra words documents use for common fields (label matching).
const SYNONYMS = {
  po_number: ['po no', 'p o no', 'purchase order no', 'order no', 'po number'], invoice_number: ['invoice no', 'inv no', 'bill no', 'tax invoice no'],
  quotation_number: ['quotation no', 'quote no', 'ref no'], vpo_number: ['po no', 'purchase order no'], gstin: ['gstin', 'gst no', 'gst in'],
  po_date: ['po date', 'order date', 'dated'], invoice_date: ['invoice date', 'inv date', 'bill date', 'dated'], quotation_date: ['quotation date', 'date'],
  po_value: ['sub total', 'subtotal', 'taxable value', 'total before tax', 'basic amount'], amount: ['taxable value', 'sub total', 'subtotal', 'basic amount'],
  gst_amount: ['total gst', 'gst amount', 'total tax', 'igst', 'cgst sgst'], value: ['taxable value', 'sub total', 'basic amount'],
  phone: ['phone', 'mobile', 'mob', 'tel', 'contact no'], email: ['email', 'e mail'], contact_person: ['contact person', 'attn', 'kind attn', 'attention'],
  lr_awb_number: ['lr no', 'awb no', 'docket no', 'consignment no'], delivery_date: ['delivery date', 'delivery by', 'delivery'],
  project_name: ['project name', 'project', 'subject'], project_location: ['site address', 'site', 'ship to', 'delivery address'], courier: ['courier', 'transporter', 'carrier'], payment_terms: ['payment terms', 'terms of payment'],
};

function localMatch(fields, text, choices) {
  const lines = text.split(/\r?\n/).map(l => l.replace(/\s{2,}/g, '  ').trim()).filter(Boolean);
  const raw = {};
  // Labels in priority order (document synonyms before the form label); whole words only, so "GST" ≠ "GSTIN".
  const after = labels => {
    for (const lab of labels) {
      if (!norm(lab)) continue;
      for (const [i, line] of lines.entries()) {
        if (!` ${norm(line)} `.includes(` ${norm(lab)} `)) continue;
        // value after "Label:" / "Label -" on the same line, else the next line
        const m = line.match(new RegExp(`${lab.split(/\s+/).map(w => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('[\\s.]*')}[\\s.#]*(?:no\\.?|number)?\\s*[:\\-–]?\\s*(.+)`, 'i'));
        const v = m?.[1]?.split(/\s{2,}/)[0]?.trim();
        if (v && v.length < 200) return v;
        if (lines[i + 1]) return lines[i + 1];
      }
    }
    return null;
  };
  for (const f of fields) {
    if (f.type === 'ref') {
      const t = norm(text);
      const hit = (choices[f.key] ?? []).filter(c => norm(c.label).length > 2 && t.includes(norm(c.label))).sort((a, b) => b.label.length - a.label.length)[0];
      if (hit) raw[f.key] = hit.label;
      continue;
    }
    if (f.type === 'enum') { const hit = f.options.find(o => norm(text).includes(norm(o))); if (hit) raw[f.key] = hit; continue; }
    if (f.key === 'gstin') { const m = text.match(/\b\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]\b/); if (m) raw.gstin = m[0]; continue; }
    if (f.key === 'email') { const m = text.match(/[\w.+-]+@[\w-]+\.[\w.]+/); if (m) raw.email = m[0]; continue; }
    const v = after([...(SYNONYMS[f.key] ?? []), f.label]);
    if (v != null) raw[f.key] = v;
  }
  if (!raw.serial_numbers && fields.some(f => f.key === 'serial_numbers')) {
    const sn = [...text.matchAll(/(?:s\/?n|serial(?:\s*no)?)\s*[:\-]?\s*([A-Z0-9-]{5,})/gi)].map(m => m[1]);
    if (sn.length) raw.serial_numbers = sn.join('\n');
  }
  return raw;
}

// ---------- text formats we can read without OCR
function docxText(buf) {
  // Minimal zip reader: find word/document.xml in the central directory and inflate it.
  const eocd = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  if (eocd < 0) throw err(415, 'Not a valid .docx file');
  let p = buf.readUInt32LE(eocd + 16);
  for (let n = buf.readUInt16LE(eocd + 10); n-- > 0;) {
    const method = buf.readUInt16LE(p + 10), size = buf.readUInt32LE(p + 20), nameLen = buf.readUInt16LE(p + 28);
    const extra = buf.readUInt16LE(p + 30), comment = buf.readUInt16LE(p + 32), local = buf.readUInt32LE(p + 42);
    const name = buf.toString('utf8', p + 46, p + 46 + nameLen);
    if (name === 'word/document.xml') {
      const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
      const data = buf.subarray(start, start + size);
      const xml = (method === 8 ? inflateRawSync(data) : data).toString('utf8');
      return xml.replace(/<\/w:p>/g, '\n').replace(/<w:tab\/>/g, '\t').replace(/<[^>]+>/g, '')
        .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'");
    }
    p += 46 + nameLen + extra + comment;
  }
  throw err(415, 'No document text found in this .docx');
}

/** POST /api/extract?entity=orders&name=po.pdf (raw body) → { values, engine, filled, text? } */
export async function extract(ctx) {
  const e = entities[ctx.query.entity];
  if (!e) throw err(404, 'Unknown form');
  const chunks = []; let size = 0;
  for await (const c of ctx.req) { size += c.length; if (size > MAX) throw err(413, 'File larger than 20 MB'); chunks.push(c); }
  const data = Buffer.concat(chunks);
  if (!data.length) throw err(400, 'Empty file');
  const name = String(ctx.query.name ?? 'document');
  let mime = String(ctx.req.headers['content-type'] ?? '').split(';')[0].toLowerCase();
  if (!mime || mime === 'application/octet-stream') mime = /\.pdf$/i.test(name) ? 'application/pdf' : /\.docx$/i.test(name) ? 'docx' : /\.(txt|csv)$/i.test(name) ? 'text/plain' : /\.png$/i.test(name) ? 'image/png' : /\.jpe?g$/i.test(name) ? 'image/jpeg' : mime;
  const file = { data, mime, text: null };
  if (/wordprocessingml|docx/.test(mime) || /\.docx$/i.test(name)) file.text = docxText(data);
  else if (/^text\/|csv/.test(mime)) file.text = data.toString('utf8');
  else if (!IMAGE.test(mime) && mime !== 'application/pdf') throw err(415, 'Upload an image, PDF, Word (.docx) or text file');

  const fields = fillable(e);
  const choices = Object.fromEntries(fields.filter(f => f.type === 'ref').map(f => [f.key, refChoices(ctx.db, f)]));
  let raw, engine = 'local';
  const c = await claude();
  if (c) {
    try { raw = await withClaude(c, e, fields, choices, file, file.text); engine = 'claude'; }
    catch (x) { if (x.status === 422) throw x; console.warn('Claude extraction failed, using local OCR:', x.message); }
  }
  if (!raw) {
    const dir = await mkdtemp(join(tmpdir(), 'bms-ocr-'));
    try { raw = localMatch(fields, await ocr(file, dir), choices); }
    catch (x) { if (x.status) throw x; throw err(500, `Couldn’t read the document (${x.code === 'ENOENT' ? 'OCR tools missing' : x.message})`); }
    finally { await rm(dir, { recursive: true, force: true }); }
  }
  const values = clean(fields, raw, choices);
  return { values, engine, filled: Object.keys(values).length };
}
