import { useState, type FormEvent } from 'react';
import { api, ApiError } from '../lib/api';
import Modal from './Modal';

interface ClientFormValues {
  name: string;
  email: string;
  phone: string;
  company: string;
  notes: string;
}

/** Shared by Clients.tsx (create) and ClientDetail.tsx (edit) -- same form,
 * same validation, same two API calls this app already has (POST to
 * create, PUT to update), just pointed at a different endpoint. Before
 * this, the edit half of this didn't exist in the UI at all: the backend
 * (`PUT /api/clients/:id`) was fully implemented and tested, but nothing
 * in the product ever called it, so a client's details were stuck as
 * whatever was typed at creation. */
export default function ClientFormModal({
  mode,
  clientId,
  initial,
  onClose,
  onSaved,
}: {
  mode: 'create' | 'edit';
  clientId?: number;
  initial?: Partial<ClientFormValues>;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [name, setName] = useState(initial?.name ?? '');
  const [email, setEmail] = useState(initial?.email ?? '');
  const [phone, setPhone] = useState(initial?.phone ?? '');
  const [company, setCompany] = useState(initial?.company ?? '');
  const [notes, setNotes] = useState(initial?.notes ?? '');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setSaving(true);
    try {
      const payload = { name, email, phone, company, notes };
      if (mode === 'create') {
        await api.post('/api/clients', payload);
      } else {
        await api.put(`/api/clients/${clientId}`, payload);
      }
      onSaved();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : `Could not ${mode === 'create' ? 'save' : 'update'} the client.`);
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal title={mode === 'create' ? 'Add client' : 'Edit client'} onClose={onClose}>
      {error && <div className="error-banner">{error}</div>}
      <form className="stack" onSubmit={onSubmit}>
        <div className="field"><label htmlFor="c-name">Name</label><input id="c-name" required value={name} onChange={(e) => setName(e.target.value)} /></div>
        <div className="field"><label htmlFor="c-company">Company</label><input id="c-company" value={company} onChange={(e) => setCompany(e.target.value)} /></div>
        <div className="field"><label htmlFor="c-email">Email</label><input id="c-email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} /></div>
        <div className="field"><label htmlFor="c-phone">Phone</label><input id="c-phone" value={phone} onChange={(e) => setPhone(e.target.value)} /></div>
        <div className="field"><label htmlFor="c-notes">Notes</label><textarea id="c-notes" rows={3} value={notes} onChange={(e) => setNotes(e.target.value)} /></div>
        <button className="btn" type="submit" disabled={saving}>{saving ? 'Saving…' : mode === 'create' ? 'Save client' : 'Save changes'}</button>
      </form>
    </Modal>
  );
}
