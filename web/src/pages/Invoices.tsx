import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api, ApiError } from '../lib/api';
import { formatDate } from '../lib/date';

interface Invoice {
  id: number;
  number: string;
  status: string;
  client_name: string;
  due_date: string;
  currency: string;
  total: number;
}

export default function Invoices() {
  const [invoices, setInvoices] = useState<Invoice[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const navigate = useNavigate();

  useEffect(() => {
    api.get<Invoice[]>('/api/invoices')
      .then(setInvoices)
      .catch((err) => setError(err instanceof ApiError ? err.message : 'Could not load invoices. Try refreshing the page.'));
  }, []);

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Invoices</h1>
          <p>Everything you've billed.</p>
        </div>
        <button className="btn" onClick={() => navigate('/invoices/new')}>+ New invoice</button>
      </div>

      <div className="panel">
        {error && <div className="error-banner">{error}</div>}
        {!invoices ? (
          <div className="loading-state">Loading invoices…</div>
        ) : invoices.length === 0 ? (
          <div className="empty">No invoices yet. Create your first one.</div>
        ) : (
          <div className="table-scroll">
            <table className="data">
              <thead><tr><th>Number</th><th>Client</th><th>Due</th><th>Status</th><th>Total</th></tr></thead>
              <tbody>
                {invoices.map((inv) => (
                  <tr key={inv.id} className="clickable" onClick={() => navigate(`/invoices/${inv.id}`)}>
                    <td>{inv.number}</td>
                    <td>{inv.client_name}</td>
                    <td>{formatDate(inv.due_date)}</td>
                    <td><span className={`badge badge-${inv.status}`}>{inv.status}</span></td>
                    {/* Each invoice carries its own currency (set at creation,
                        see NewInvoice.tsx) -- a tenant isn't limited to one
                        currency, so this must not hardcode a single label. */}
                    <td>{inv.currency} {Number(inv.total).toLocaleString()}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </>
  );
}
