import { useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import { api, ApiError } from '../lib/api';
import { formatDate } from '../lib/date';

interface Item { id: number; description: string; quantity: number; unit_price: number; }
interface Invoice {
  id: number;
  number: string;
  status: string;
  client_name: string;
  client_email: string | null;
  issue_date: string;
  due_date: string;
  currency: string;
  notes: string | null;
  items: Item[];
}

const NEXT_STATUS: Record<string, string[]> = {
  draft: ['sent', 'void'],
  sent: ['paid', 'overdue', 'void'],
  overdue: ['paid', 'void'],
  paid: [],
  void: [],
};

export default function InvoiceDetail() {
  const { id } = useParams();
  const [invoice, setInvoice] = useState<Invoice | null>(null);
  const [updating, setUpdating] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function load() {
    api.get<Invoice>(`/api/invoices/${id}`)
      .then(setInvoice)
      .catch((err) => setError(err instanceof ApiError ? err.message : 'Could not load this invoice. Try refreshing the page.'));
  }
  useEffect(load, [id]);

  async function setStatus(status: string) {
    setUpdating(true);
    setError(null);
    try {
      await api.patch(`/api/invoices/${id}/status`, { status });
      load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not update the status.');
    } finally {
      setUpdating(false);
    }
  }

  if (error && !invoice) {
    return (
      <div className="panel">
        <div className="error-banner">{error}</div>
      </div>
    );
  }
  if (!invoice) return <div className="loading-state">Loading invoice…</div>;
  const total = invoice.items.reduce((sum, i) => sum + Number(i.quantity) * Number(i.unit_price), 0);

  return (
    <>
      <div className="page-head">
        <div>
          <h1>{invoice.number}</h1>
          <p>
            Billed to {invoice.client_name}
            {invoice.client_email && <span className="client-email">{invoice.client_email}</span>}
          </p>
        </div>
        <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
          <span className={`badge badge-${invoice.status}`}>{invoice.status}</span>
          <button className="btn ghost" onClick={() => api.downloadInvoicePdf(invoice.id, `${invoice.number}.pdf`)}>Download PDF</button>
        </div>
      </div>

      {error && <div className="error-banner">{error}</div>}

      <div className="detail-grid">
        <div className="panel">
          <h2>Line items</h2>
          <table className="data">
            <thead><tr><th>Description</th><th>Qty</th><th>Unit price</th><th>Amount</th></tr></thead>
            <tbody>
              {invoice.items.map((item) => (
                <tr key={item.id}>
                  <td>{item.description}</td>
                  <td>{item.quantity}</td>
                  <td>{invoice.currency} {Number(item.unit_price).toFixed(2)}</td>
                  <td>{invoice.currency} {(Number(item.quantity) * Number(item.unit_price)).toFixed(2)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <div style={{ textAlign: 'right', marginTop: 14, fontSize: 18, fontWeight: 700 }}>
            Total: {invoice.currency} {total.toFixed(2)}
          </div>
          {invoice.notes && <p style={{ color: 'var(--soft)', marginTop: 14 }}>{invoice.notes}</p>}
        </div>

        <div className="panel">
          <h2>Details</h2>
          <dl className="kv">
            <dt>Issue date</dt><dd>{formatDate(invoice.issue_date)}</dd>
            <dt>Due date</dt><dd>{formatDate(invoice.due_date)}</dd>
            <dt>Currency</dt><dd>{invoice.currency}</dd>
          </dl>

          {NEXT_STATUS[invoice.status]?.length > 0 && (
            <>
              <h2 style={{ marginTop: 20 }}>Move to</h2>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                {NEXT_STATUS[invoice.status].map((s) => (
                  <button key={s} className="btn ghost sm" disabled={updating} onClick={() => setStatus(s)}>{s}</button>
                ))}
              </div>
            </>
          )}
        </div>
      </div>
    </>
  );
}
