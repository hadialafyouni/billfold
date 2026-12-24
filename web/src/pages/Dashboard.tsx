import { useEffect, useState } from 'react';
import { api, ApiError } from '../lib/api';
import { useAuth } from '../lib/auth';

interface CurrencyAmount {
  currency: string;
  revenue?: string;
  amount?: string;
  count?: number;
}

interface Stats {
  revenueByCurrency: CurrencyAmount[];
  outstandingByCurrency: CurrencyAmount[];
  outstandingCount: number;
  clientCount: number;
  recentActivity: { action: string; detail: string; created_at: string }[];
}

/** Renders one line per currency actually in use, instead of assuming
 * there's only ever one. Most tenants will only ever see a single line
 * here, but a tenant billing in more than one currency gets each one
 * called out separately rather than silently added together. */
function CurrencyBreakdown({ rows, field }: { rows: CurrencyAmount[]; field: 'revenue' | 'amount' }) {
  if (rows.length === 0) return <div className="value">0</div>;
  if (rows.length === 1) return <div className="value">{rows[0].currency} {Number(rows[0][field]).toLocaleString()}</div>;
  return (
    <div className="value multi-currency">
      {rows.map((r) => (
        <div key={r.currency}>{r.currency} {Number(r[field]).toLocaleString()}</div>
      ))}
    </div>
  );
}

const ACTION_LABELS: Record<string, string> = {
  signup: 'Workspace created',
  'client.created': 'Client added',
  'client.updated': 'Client updated',
  'client.deleted': 'Client removed',
  'invoice.created': 'Invoice created',
  'invoice.status_changed': 'Invoice status changed',
  'billing.upgraded': 'Upgraded to Pro',
};

export default function Dashboard() {
  const { tenant } = useAuth();
  const [stats, setStats] = useState<Stats | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api.get<Stats>('/api/dashboard/stats')
      .then(setStats)
      .catch((err) => setError(err instanceof ApiError ? err.message : 'Could not load the dashboard. Try refreshing the page.'));
  }, []);

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Dashboard</h1>
          <p>What's moving in {tenant?.name}.</p>
        </div>
      </div>

      {error && <div className="error-banner">{error}</div>}

      <div className="stat-row">
        <div className="stat">
          <div className="label">Revenue collected</div>
          <CurrencyBreakdown rows={stats?.revenueByCurrency ?? []} field="revenue" />
        </div>
        <div className="stat">
          <div className="label">Outstanding</div>
          <CurrencyBreakdown rows={stats?.outstandingByCurrency ?? []} field="amount" />
        </div>
        <div className="stat">
          <div className="label">Unpaid invoices</div>
          <div className="value">{stats?.outstandingCount ?? 0}</div>
        </div>
        <div className="stat">
          <div className="label">Clients</div>
          <div className="value">{stats?.clientCount ?? 0}</div>
        </div>
      </div>

      <div className="panel">
        <h2>Recent activity</h2>
        {!stats || stats.recentActivity.length === 0 ? (
          <div className="empty">Nothing yet. Add a client or create your first invoice.</div>
        ) : (
          <ul className="activity-list">
            {stats.recentActivity.map((a, i) => (
              <li key={i}>
                <span>
                  <b>{ACTION_LABELS[a.action] ?? a.action}</b>
                  {a.detail && <span className="activity-detail">{a.detail}</span>}
                </span>
                <span>{new Date(a.created_at).toLocaleString()}</span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </>
  );
}
