const BASE = import.meta.env.VITE_API_URL ?? 'http://localhost:4000';

export class ApiError extends Error {
  constructor(message: string, public status: number) {
    super(message);
  }
}

function getToken() {
  return localStorage.getItem('billfold_token');
}

async function request<T>(path: string, options: RequestInit = {}): Promise<T> {
  const token = getToken();
  // `Headers` normalizes whichever of the three HeadersInit shapes
  // (a plain object, a Headers instance, or an array of pairs) options
  // happened to be given, instead of assuming it's always a plain object.
  // This app only ever calls api.get/post/etc without custom headers, so
  // that assumption always held in practice, but there's no need to tell
  // the type system "trust me" when building it this way is just as easy.
  const headers = new Headers(options.headers);
  if (options.body) headers.set('Content-Type', 'application/json');
  if (token) headers.set('Authorization', `Bearer ${token}`);

  const res = await fetch(`${BASE}${path}`, { ...options, headers });

  if (res.status === 401) {
    localStorage.removeItem('billfold_token');
    localStorage.removeItem('billfold_user');
    if (!path.includes('/auth/')) window.location.href = '/login';
  }

  const contentType = res.headers.get('content-type') ?? '';
  if (!res.ok) {
    const body = contentType.includes('json') ? await res.json().catch(() => ({})) : {};
    throw new ApiError(body.error ?? `Request failed with status ${res.status}`, res.status);
  }
  if (contentType.includes('json')) return res.json();
  return res as unknown as T;
}

/** Downloads a file from an authenticated endpoint. A plain <a href> can't
 * carry the bearer token, so this fetches the bytes ourselves and triggers
 * the save via a throwaway object URL. */
async function downloadFile(path: string, filename: string) {
  const token = getToken();
  const res = await fetch(`${BASE}${path}`, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
  if (!res.ok) throw new ApiError('Could not download the file.', res.status);
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

export const api = {
  get: <T>(path: string) => request<T>(path),
  post: <T>(path: string, body?: unknown) => request<T>(path, { method: 'POST', body: body ? JSON.stringify(body) : undefined }),
  put: <T>(path: string, body?: unknown) => request<T>(path, { method: 'PUT', body: JSON.stringify(body) }),
  patch: <T>(path: string, body?: unknown) => request<T>(path, { method: 'PATCH', body: JSON.stringify(body) }),
  delete: <T>(path: string) => request<T>(path, { method: 'DELETE' }),
  downloadInvoicePdf: (invoiceId: number, filename: string) => downloadFile(`/api/invoices/${invoiceId}/pdf`, filename),
  base: BASE,
  getToken,
};
