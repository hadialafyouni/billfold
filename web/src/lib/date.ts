/** Formats a 'YYYY-MM-DD' calendar date (no time component, as the API
 * sends issue_date/due_date) for display. Deliberately avoids
 * `new Date(dateString).toLocaleDateString()`: a date-only ISO string is
 * parsed as UTC midnight, and formatting that in the browser's local
 * timezone shifts the day backward for anyone west of UTC. Building the
 * Date from explicit UTC components, then formatting back in UTC, keeps
 * the same calendar day in and out regardless of the viewer's timezone. */
export function formatDate(value: string): string {
  const [y, m, d] = value.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric', timeZone: 'UTC' });
}
