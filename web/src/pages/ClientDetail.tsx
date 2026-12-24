import { useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { api, ApiError } from '../lib/api';
import ClientFormModal from '../components/ClientFormModal';

interface Client {
  id: number;
  name: string;
  email: string | null;
  phone: string | null;
  company: string | null;
  notes: string | null;
}
interface Invoice {
  id: number;
  number: string;
  status: string;
  client_id: number;
  currency: string;
  total: number;
}

export default function ClientDetail() {
  const { id } = useParams();
  const navigate = useNavigate();
  const [client, setClient] = useState<Client | null>(null);
  const [invoices, setInvoices] = useState<Invoice[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [showEdit, setShowEdit] = useState(false);

  function load() {
    setError(null);
    Promise.all([
      api.get<Client>(`/api/clients/${id}`),
      api.get<Invoice[]>('/api/invoices'),
    ])
      .then(([clientData, allInvoices]) => {
        setClient(clientData);
        setInvoices(allInvoices.filter((i) => i.client_id === Number(id)));
      })
      .catch((err) => setError(err instanceof ApiError ? err.message : 'Could not load this client. Try refreshing the page.'));
  }
  useEffect(load, [id]);

  async function onDelete() {
    if (!confirm('Delete this client? This cannot be undone.')) return;
    setDeleting(true);
    setError(null);
    try {
      await api.delete(`/api/clients/${id}`);
      navigate('/clients');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not delete this client.');
      setDeleting(false);
    }
  }

  if (error && !client) {
    return (
      <div className="panel">
        <div className="error-banner">{error}</div>
      </div>
    );
  }
  if (!client) return <div className="loading-state">Loading client…</div>;

  return (
    <>
      <div className="page-head">
        <div>
          <h1>{client.name}</h1>
          <p>{client.company ?? 'No company on file'}</p>
        </div>
        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
          <button className="btn ghost" onClick={() => setShowEdit(true)}>Edit</button>
          <button className="btn ghost" onClick={() => navigate(`/invoices/new?clientId=${client.id}`)}>+ New invoice</button>
          <button className="btn danger" onClick={onDelete} disabled={deleting}>{deleting ? 'Deleting…' : 'Delete'}</button>
        </div>
      </div>

      {error && <div className="error-banner">{error}</div>}

      <div className="detail-grid">
        <div className="panel">
          <h2>Invoices</h2>
          {invoices.length === 0 ? (
            <div className="empty">No invoices for this client yet.</div>
          ) : (
            <div className="table-scroll">
              <table className="data">
                <thead><tr><th>Number</th><th>Status</th><th>Total</th></tr></thead>
                <tbody>
                  {invoices.map((inv) => (
                    <tr key={inv.id} className="clickable" onClick={() => navigate(`/invoices/${inv.id}`)}>
                      <td>{inv.number}</td>
                      <td><span className={`badge badge-${inv.status}`}>{inv.status}</span></td>
                      <td>{inv.currency} {Number(inv.total).toLocaleString()}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
        <div className="panel">
          <h2>Contact</h2>
          <dl className="kv">
            <dt>Email</dt><dd>{client.email ?? '—'}</dd>
            <dt>Phone</dt><dd>{client.phone ?? '—'}</dd>
            <dt>Notes</dt><dd>{client.notes ?? '—'}</dd>
          </dl>
        </div>
      </div>

      {showEdit && (
        <ClientFormModal
          mode="edit"
          clientId={client.id}
          initial={{
            name: client.name,
            email: client.email ?? '',
            phone: client.phone ?? '',
            company: client.company ?? '',
            notes: client.notes ?? '',
          }}
          onClose={() => setShowEdit(false)}
          onSaved={() => { setShowEdit(false); load(); }}
        />
      )}
    </>
  );
}
