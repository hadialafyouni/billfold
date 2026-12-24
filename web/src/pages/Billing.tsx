import { useEffect, useState } from 'react';
import { api, ApiError } from '../lib/api';
import { useAuth } from '../lib/auth';

export default function Billing() {
  const { user, tenant } = useAuth();
  const [plan, setPlan] = useState<{ plan: string; subscription_status: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const canManage = user?.role === 'owner' || user?.role === 'admin';

  useEffect(() => {
    api.get<{ plan: string; subscription_status: string }>('/api/billing/status')
      .then(setPlan)
      .catch((err) => setError(err instanceof ApiError ? err.message : 'Could not load billing status. Try refreshing the page.'));
  }, []);

  async function upgrade() {
    setError(null);
    setLoading(true);
    try {
      const res = await api.post<{ url: string }>('/api/billing/checkout');
      window.location.href = res.url;
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not start checkout.');
    } finally {
      setLoading(false);
    }
  }

  return (
    <>
      <div className="page-head">
        <div><h1>Billing</h1><p>{tenant?.name}'s plan.</p></div>
      </div>

      {error && <div className="error-banner">{error}</div>}

      <div className="detail-grid">
        <div className="panel">
          <h2>Free</h2>
          <p style={{ color: 'var(--soft)' }}>Clients, invoices and PDFs, for one business.</p>
          <ul>
            <li>Unlimited clients</li>
            <li>Unlimited invoices</li>
            <li>PDF export</li>
          </ul>
          {plan?.plan === 'free' && <span className="badge badge-paid">Current plan</span>}
        </div>
        <div className="panel">
          <h2>Pro</h2>
          <p style={{ color: 'var(--soft)' }}>Everything in Free, plus team roles and priority support.</p>
          <ul>
            <li>Invite admins and members</li>
            <li>Activity log and audit trail</li>
            <li>Priority support</li>
          </ul>
          {plan?.plan === 'pro' ? (
            <span className="badge badge-paid">Current plan</span>
          ) : canManage ? (
            <button className="btn" onClick={upgrade} disabled={loading}>{loading ? 'Starting checkout…' : 'Upgrade to Pro'}</button>
          ) : (
            <p style={{ fontSize: 13, color: 'var(--soft)' }}>Ask an owner or admin to upgrade.</p>
          )}
        </div>
      </div>
    </>
  );
}
