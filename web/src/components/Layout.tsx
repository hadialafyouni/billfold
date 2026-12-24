import { NavLink, Outlet, Navigate } from 'react-router-dom';
import { useAuth } from '../lib/auth';

export default function Layout() {
  const { user, tenant, ready, logout } = useAuth();

  if (!ready) return null;
  if (!user || !tenant) return <Navigate to="/login" replace />;

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <div className="brand">Billfold</div>
        <nav>
          <NavLink to="/" end className={({ isActive }) => (isActive ? 'active' : '')}>Dashboard</NavLink>
          <NavLink to="/clients" className={({ isActive }) => (isActive ? 'active' : '')}>Clients</NavLink>
          <NavLink to="/invoices" className={({ isActive }) => (isActive ? 'active' : '')}>Invoices</NavLink>
          <NavLink to="/billing" className={({ isActive }) => (isActive ? 'active' : '')}>Billing</NavLink>
        </nav>
        <div className="tenant">
          <b>{tenant.name}</b>
          <span className={`plan-badge ${tenant.plan === 'pro' ? 'plan-pro' : 'plan-free'}`}>{tenant.plan === 'pro' ? 'Pro plan' : 'Free plan'}</span>
          <div className="user-row">
            <span className="user-name">{user.name}</span>
            <span className="role-tag">{user.role}</span>
          </div>
          <button className="logout" onClick={logout}>Log out</button>
        </div>
      </aside>
      <main className="main">
        <Outlet />
      </main>
    </div>
  );
}
