// Module 29 — uploads at any stage. Bytes on disk under data/uploads, metadata in `documents`.
import { createWriteStream, createReadStream, mkdirSync, unlinkSync, statSync } from 'node:fs';
import { join, extname } from 'node:path';
import { randomBytes } from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import { Transform } from 'node:stream';
import { err, MIME } from './http.js';
import { def } from './crud.js';

const MAX = 25 * 1024 * 1024;
const INLINE = /^(image\/(png|jpe?g|gif|webp)|application\/pdf)$/;

export function filesApi(dir) {
  mkdirSync(dir, { recursive: true });

  async function upload(ctx) {
    const { entity, record_id, category = 'other' } = ctx.query;
    const name = String(ctx.query.name || 'file').slice(0, 200);
    const e = def(entity);
    const rec = ctx.store.raw(entity, +record_id);
    if (!rec) throw err(404, 'Record not found');
    const path = randomBytes(16).toString('hex') + extname(name).toLowerCase().replace(/[^.\w]/g, '');
    let size = 0;
    const limit = new Transform({ transform(c, _, cb) { size += c.length; cb(size > MAX ? err(413, 'File larger than 25 MB') : null, c); } });
    try { await pipeline(ctx.req, limit, createWriteStream(join(dir, path))); } catch (x) { try { unlinkSync(join(dir, path)); } catch {} throw x; }
    const orderId = entity === 'orders' ? rec.id : ('order_id' in e.fields ? rec.order_id : null);
    const mime = String(ctx.req.headers['content-type'] || MIME[extname(name)] || 'application/octet-stream').split(';')[0];
    const id = Number(ctx.db.prepare(`INSERT INTO documents (entity, record_id, order_id, category, name, mime, size, uploaded_by, created_by, path)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(entity, rec.id, orderId, category, name, mime, size, ctx.user.id, ctx.user.id, path).lastInsertRowid);
    ctx.db.prepare('UPDATE documents SET code = ? WHERE id = ?').run(`DOC-${String(id).padStart(4, '0')}`, id);
    return ctx.get('documents', id);
  }

  function download(ctx, res) {
    const doc = ctx.db.prepare('SELECT * FROM documents WHERE id = ?').get(+ctx.params.id);
    if (!doc) throw err(404, 'File not found');
    const file = join(dir, doc.path);
    const st = statSync(file, { throwIfNoEntry: false });
    if (!st) throw err(404, 'File missing on disk');
    const inline = INLINE.test(doc.mime) && ctx.query.download == null;
    res.writeHead(200, {
      'Content-Type': inline ? doc.mime : 'application/octet-stream',
      'Content-Length': st.size,
      'Content-Disposition': `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(doc.name)}`,
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'private, max-age=86400',
    });
    createReadStream(file).pipe(res);
  }

  function remove(ctx) {
    const doc = ctx.db.prepare('SELECT * FROM documents WHERE id = ?').get(+ctx.params.id);
    if (!doc) throw err(404, 'File not found');
    ctx.db.prepare('DELETE FROM documents WHERE id = ?').run(doc.id);
    try { unlinkSync(join(dir, doc.path)); } catch {}
    return { ok: true };
  }

  return { upload, download, remove };
}
