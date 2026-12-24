import { useState } from 'react';
import { Link, Navigate, useNavigate } from 'react-router-dom';
import { useAuth } from '../lib/auth';
import { ApiError } from '../lib/api';

export default function Signup() {
  const { signup, user, ready } = useAuth();
  const navigate = useNavigate();
  const [businessName, setBusinessName] = useState('');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  if (ready && user) return <Navigate to="/" replace />;

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      await signup(businessName, name, email, password);
      navigate('/');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Something went wrong. Try again.');
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="auth-shell">
      <div className="auth-card">
        <div className="brand">Billfold</div>
        <p className="sub">Set up your workspace. No card required.</p>
        {error && <div className="error-banner">{error}</div>}
        <form className="stack" onSubmit={onSubmit}>
          <div className="field">
            <label htmlFor="businessName">Business name</label>
            <input id="businessName" required value={businessName} onChange={(e) => setBusinessName(e.target.value)} placeholder="Acme Studio" />
          </div>
          <div className="field">
            <label htmlFor="name">Your name</label>
            <input id="name" required value={name} onChange={(e) => setName(e.target.value)} />
          </div>
          <div className="field">
            <label htmlFor="email">Email</label>
            <input id="email" type="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
          </div>
          <div className="field">
            <label htmlFor="password">Password</label>
            <input id="password" type="password" minLength={8} required value={password} onChange={(e) => setPassword(e.target.value)} />
          </div>
          <button className="btn" type="submit" disabled={loading}>{loading ? 'Creating…' : 'Create workspace'}</button>
        </form>
        <div className="switch">Already have one? <Link to="/login">Log in</Link></div>
      </div>
    </div>
  );
}
