import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { api } from './api';

interface User {
  id: number;
  name: string;
  email: string;
  role: 'owner' | 'admin' | 'member';
}
interface Tenant {
  id: number;
  name: string;
  plan: 'free' | 'pro';
}
interface AuthState {
  user: User | null;
  tenant: Tenant | null;
  ready: boolean;
  login: (email: string, password: string) => Promise<void>;
  signup: (businessName: string, name: string, email: string, password: string) => Promise<void>;
  logout: () => void;
}

const AuthContext = createContext<AuthState | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [tenant, setTenant] = useState<Tenant | null>(null);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    const storedUser = localStorage.getItem('billfold_user');
    const storedTenant = localStorage.getItem('billfold_tenant');
    if (storedUser && storedTenant) {
      setUser(JSON.parse(storedUser));
      setTenant(JSON.parse(storedTenant));
    }
    setReady(true);
  }, []);

  function persist(data: { token: string; user: User; tenant: Tenant }) {
    localStorage.setItem('billfold_token', data.token);
    localStorage.setItem('billfold_user', JSON.stringify(data.user));
    localStorage.setItem('billfold_tenant', JSON.stringify(data.tenant));
    setUser(data.user);
    setTenant(data.tenant);
  }

  async function login(email: string, password: string) {
    const data = await api.post<{ token: string; user: User; tenant: Tenant }>('/api/auth/login', { email, password });
    persist(data);
  }

  async function signup(businessName: string, name: string, email: string, password: string) {
    const data = await api.post<{ token: string; user: User; tenant: Tenant }>('/api/auth/signup', { businessName, name, email, password });
    persist(data);
  }

  function logout() {
    localStorage.removeItem('billfold_token');
    localStorage.removeItem('billfold_user');
    localStorage.removeItem('billfold_tenant');
    setUser(null);
    setTenant(null);
  }

  return <AuthContext.Provider value={{ user, tenant, ready, login, signup, logout }}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
