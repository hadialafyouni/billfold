import { describe, it, expect, beforeAll } from 'vitest';
import request from 'supertest';
import { execFileSync } from 'node:child_process';
import { writeFileSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../src/app.js';
import { resetDatabase } from './setup.js';

/** Extracts the text of a PDF via poppler's `pdftotext`, which handles
 * PDFKit's (compressed, modern-xref) output correctly — unlike the
 * abandoned `pdf-parse` npm package, whose bundled pdf.js build predates
 * the xref format PDFKit now writes and throws "bad XRef entry" on it. */
function pdfToText(buffer: Buffer): string {
  const path = join(tmpdir(), `dates-test-${Date.now()}-${Math.random().toString(36).slice(2)}.pdf`);
  writeFileSync(path, buffer);
  try {
    return execFileSync('pdftotext', ['-layout', path, '-'], { encoding: 'utf8' });
  } finally {
    unlinkSync(path);
  }
}

const app = createApp();

/** Regression test: DATE columns must round-trip as the exact calendar day
 * that was sent in, with no off-by-one shift from timezone conversion
 * (mysql2 returning a JS Date built in the server's local timezone, then
 * something formatting it in a different timezone). The pool is configured
 * with dateStrings for exactly this reason — this test is what would have
 * caught it. */
describe('invoice dates', () => {
  let token: string;
  let clientId: number;

  beforeAll(async () => {
    await resetDatabase();
    const signup = await request(app).post('/api/auth/signup').send({
      businessName: 'Date Co', name: 'Owner', email: 'owner@dateco.test', password: 'password123',
    });
    token = signup.body.token;
    const client = await request(app).post('/api/clients').set('Authorization', `Bearer ${token}`).send({ name: 'Client' });
    clientId = client.body.id;
  });

  it('returns issue_date and due_date as the exact strings that were sent, unshifted', async () => {
    const create = await request(app).post('/api/invoices').set('Authorization', `Bearer ${token}`).send({
      clientId, issueDate: '2026-12-23', dueDate: '2027-01-06', currency: 'USD',
      items: [{ description: 'Work', quantity: 1, unitPrice: 100 }],
    });

    const detail = await request(app).get(`/api/invoices/${create.body.id}`).set('Authorization', `Bearer ${token}`);
    expect(detail.body.issue_date).toBe('2026-12-23');
    expect(detail.body.due_date).toBe('2027-01-06');

    const list = await request(app).get('/api/invoices').set('Authorization', `Bearer ${token}`);
    const invoice = list.body.find((i: any) => i.id === create.body.id);
    expect(invoice.due_date).toBe('2027-01-06');
  });

  it('embeds the correct, unshifted date in the generated PDF', async () => {
    const create = await request(app).post('/api/invoices').set('Authorization', `Bearer ${token}`).send({
      clientId, issueDate: '2026-12-23', dueDate: '2027-01-06', currency: 'USD',
      items: [{ description: 'Work', quantity: 1, unitPrice: 100 }],
    });
    const pdf = await request(app)
      .get(`/api/invoices/${create.body.id}/pdf`)
      .set('Authorization', `Bearer ${token}`)
      // supertest/superagent doesn't know "application/pdf" is binary and
      // would otherwise decode it as UTF-8 text, corrupting the bytes; force
      // it to hand back the raw Buffer instead.
      .buffer()
      .parse((res, callback) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => callback(null, Buffer.concat(chunks)));
      });
    const text = pdfToText(pdf.body as Buffer);
    expect(text).toContain('Dec 23, 2026');
    expect(text).toContain('Jan 6, 2027');
    // The specific bug this guards against: the previous implementation
    // rendered the day before whenever the process ran east of UTC.
    expect(text).not.toContain('Dec 22, 2026');
  });
});
