import PDFDocument from 'pdfkit';
import { multiplyMoney, sumMoney } from './money.js';

interface InvoiceRow {
  number: string;
  status: string;
  issue_date: string | Date;
  due_date: string | Date;
  currency: string;
  notes: string | null;
  client_name: string;
  client_email: string | null;
  tenant_name: string;
}

interface ItemRow {
  description: string;
  // DECIMAL columns, returned as exact strings (see db/pool.ts) -- NOT
  // numbers, specifically so nothing does float arithmetic on them.
  quantity: string;
  unit_price: string;
}

/** The pool is configured with dateStrings, so this always receives a plain
 * 'YYYY-MM-DD' string. Building the Date from explicit UTC components (and
 * formatting back in UTC) means the same calendar day goes in and comes
 * out, whatever timezone this process happens to run in. */
const formatDate = (value: string | Date) => {
  const [y, m, d] = String(value).split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric', timeZone: 'UTC' });
};

export function renderInvoicePdf(invoice: InvoiceRow, items: ItemRow[]) {
  const doc = new PDFDocument({ margin: 50 });
  const fmt = (amount: string) => `${invoice.currency} ${amount}`;

  doc.fontSize(20).text(invoice.tenant_name, { continued: false });
  doc.moveDown(0.3);
  doc.fontSize(10).fillColor('#666').text(`Invoice ${invoice.number}`);
  doc.moveDown();

  doc.fillColor('#000').fontSize(11);
  doc.text(`Bill to: ${invoice.client_name}${invoice.client_email ? ` (${invoice.client_email})` : ''}`);
  doc.text(`Issue date: ${formatDate(invoice.issue_date)}`);
  doc.text(`Due date: ${formatDate(invoice.due_date)}`);
  doc.text(`Status: ${invoice.status.toUpperCase()}`);
  doc.moveDown();

  const tableTop = doc.y;
  doc.font('Helvetica-Bold');
  doc.text('Description', 50, tableTop, { width: 260 });
  doc.text('Qty', 320, tableTop, { width: 60, align: 'right' });
  doc.text('Unit price', 380, tableTop, { width: 80, align: 'right' });
  doc.text('Amount', 460, tableTop, { width: 80, align: 'right' });
  doc.font('Helvetica');
  doc.moveDown(0.5);
  doc.moveTo(50, doc.y).lineTo(540, doc.y).strokeColor('#ccc').stroke();
  doc.moveDown(0.3);

  const amounts: string[] = [];
  for (const item of items) {
    const amount = multiplyMoney(item.quantity, item.unit_price);
    amounts.push(amount);
    const y = doc.y;
    doc.text(item.description, 50, y, { width: 260 });
    doc.text(String(item.quantity), 320, y, { width: 60, align: 'right' });
    doc.text(fmt(item.unit_price), 380, y, { width: 80, align: 'right' });
    doc.text(fmt(amount), 460, y, { width: 80, align: 'right' });
    doc.moveDown(0.6);
  }
  const total = sumMoney(amounts);

  doc.moveDown(0.5);
  doc.moveTo(50, doc.y).lineTo(540, doc.y).strokeColor('#ccc').stroke();
  doc.moveDown(0.5);
  doc.font('Helvetica-Bold').text(`Total: ${fmt(total)}`, { align: 'right' });

  if (invoice.notes) {
    doc.moveDown();
    doc.font('Helvetica').fontSize(10).fillColor('#666').text(invoice.notes);
  }

  doc.end();
  return doc;
}
