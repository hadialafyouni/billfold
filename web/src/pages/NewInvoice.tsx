import { useEffect, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { api, ApiError } from '../lib/api';

interface Client { id: number; name: string; }
interface Line { description: string; quantity: string; unitPrice: string; }

export default function NewInvoice() {
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const [clients, setClients] = useState<Client[]>([]);
  const [clientId, setClientId] = useState(params.get('clientId') ?? '');
  const [issueDate, setIssueDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [dueDate, setDueDate] = useState(() => new Date(Date.now() + 14 * 86400000).toISOString().slice(0, 10));
  const [currency, setCurrency] = useState('AED');
  const [notes, setNotes] = useState('');
  const [lines, setLines] = useState<Line[]>([{ description: '', quantity: '1', unitPrice: '' }]);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    api.get<Client[]>('/api/clients')
      .then(setClients)
      .catch((err) => setError(err instanceof ApiError ? err.message : 'Could not load your clients. Try refreshing the page.'));
  }, []);

  function updateLine(i: number, field: keyof Line, value: string) {
    setLines((prev) => prev.map((l, idx) => (idx === i ? { ...l, [field]: value } : l)));
  }
  function addLine() { setLines((prev) => [...prev, { description: '', quantity: '1', unitPrice: '' }]); }
  function removeLine(i: number) { setLines((prev) => prev.filter((_, idx) => idx !== i)); }

  const total = lines.reduce((sum, l) => sum + (Number(l.quantity) || 0) * (Number(l.unitPrice) || 0), 0);

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (!clientId) return setError('Pick a client.');
    const items = lines
      .filter((l) => l.description.trim())
      .map((l) => ({ description: l.description, quantity: Number(l.quantity), unitPrice: Number(l.unitPrice) }));
    if (items.length === 0) return setError('Add at least one line item.');

    setSaving(true);
    try {
      const res = await api.post<{ id: number }>('/api/invoices', {
        clientId: Number(clientId), issueDate, dueDate, currency, notes, items,
      });
      navigate(`/invoices/${res.id}`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not create the invoice.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      <div className="page-head">
        <div><h1>New invoice</h1><p>Bill a client for work done.</p></div>
      </div>

      <div className="panel" style={{ maxWidth: 680 }}>
        {error && <div className="error-banner">{error}</div>}
        <form className="stack" onSubmit={onSubmit}>
          <div className="field">
            <label htmlFor="inv-client">Client</label>
            <select id="inv-client" value={clientId} onChange={(e) => setClientId(e.target.value)} required>
              <option value="">Select a client…</option>
              {clients.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          </div>
          <div className="field-row">
            <div className="field"><label htmlFor="inv-issue">Issue date</label><input id="inv-issue" type="date" value={issueDate} onChange={(e) => setIssueDate(e.target.value)} required /></div>
            <div className="field"><label htmlFor="inv-due">Due date</label><input id="inv-due" type="date" value={dueDate} onChange={(e) => setDueDate(e.target.value)} required /></div>
          </div>
          <div className="field" style={{ maxWidth: 120 }}>
            <label htmlFor="inv-currency">Currency</label>
            <input id="inv-currency" value={currency} maxLength={3} onChange={(e) => setCurrency(e.target.value.toUpperCase())} />
          </div>

          <table className="items-table">
            <thead><tr><th style={{ width: '50%' }}>Description</th><th>Qty</th><th>Unit price</th><th></th></tr></thead>
            <tbody>
              {lines.map((l, i) => (
                <tr key={i}>
                  <td><input value={l.description} onChange={(e) => updateLine(i, 'description', e.target.value)} placeholder="Website redesign" /></td>
                  <td><input type="number" min="0" step="0.01" value={l.quantity} onChange={(e) => updateLine(i, 'quantity', e.target.value)} /></td>
                  <td><input type="number" min="0" step="0.01" value={l.unitPrice} onChange={(e) => updateLine(i, 'unitPrice', e.target.value)} /></td>
                  <td>{lines.length > 1 && <button type="button" className="btn ghost sm" onClick={() => removeLine(i)}>×</button>}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <button type="button" className="btn ghost sm" style={{ alignSelf: 'flex-start' }} onClick={addLine}>+ Add line</button>

          <div className="field"><label htmlFor="inv-notes">Notes (optional)</label><textarea id="inv-notes" rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} /></div>

          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', borderTop: '1px solid var(--line)', paddingTop: 14 }}>
            <strong style={{ fontSize: 18 }}>Total: {currency} {total.toFixed(2)}</strong>
            <button className="btn" type="submit" disabled={saving}>{saving ? 'Creating…' : 'Create invoice'}</button>
          </div>
        </form>
      </div>
    </>
  );
}
