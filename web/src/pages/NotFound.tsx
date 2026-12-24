import { Link } from 'react-router-dom';

/** Without a catch-all route, an unmatched path (a typo'd URL, an old
 * bookmark, a link to something since deleted) rendered nothing at all --
 * react-router simply has no element to show, so the page was just blank,
 * with no indication of what went wrong or how to get back. */
export default function NotFound() {
  return (
    <div className="panel" style={{ textAlign: 'center', padding: '64px 24px' }}>
      <h1 style={{ marginTop: 0 }}>Page not found</h1>
      <p style={{ color: 'var(--soft)' }}>There's nothing here. The page may have moved or been deleted.</p>
      <Link to="/" className="btn" style={{ marginTop: 8 }}>Back to dashboard</Link>
    </div>
  );
}
