import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api, ApiError } from '../lib/api';
import ClientFormModal from '../components/ClientFormModal';

interface Client {
  id: number;
  name: string;
  email: string | null;
  company: string | null;
  invoice_count: number;
}

export default function Clients() {
  const [clients, setClients] = useState<Client[] | null>(null);
  const [showForm, setShowForm] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const navigate = useNavigate();

  function load() {
    api.get<Client[]>('/api/clients')
      .then(setClients)
      .catch((err) => setError(err instanceof ApiError ? err.message : 'Could not load clients. Try refreshing the page.'));
  }
  useEffect(load, []);

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Clients</h1>
          <p>Everyone you bill.</p>
        </div>
        <button className="btn" onClick={() => setShowForm(true)}>+ Add client</button>
      </div>

      <div className="panel">
        {error && <div className="error-banner">{error}</div>}
        {!clients ? (
          <div className="loading-state">Loading clients…</div>
        ) : clients.length === 0 ? (
          <div className="empty">No clients yet. Add your first one to start invoicing.</div>
        ) : (
          <div className="table-scroll">
            <table className="data">
              <thead>
                <tr><th>Name</th><th>Company</th><th>Email</th><th>Invoices</th></tr>
              </thead>
              <tbody>
                {clients.map((c) => (
                  <tr key={c.id} className="clickable" onClick={() => navigate(`/clients/${c.id}`)}>
                    <td>{c.name}</td>
                    <td>{c.company ?? '—'}</td>
                    <td>{c.email ?? '—'}</td>
                    <td>{c.invoice_count}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {showForm && (
        <ClientFormModal
          mode="create"
          onClose={() => setShowForm(false)}
          onSaved={() => { setShowForm(false); load(); }}
        />
      )}
    </>
  );
}
