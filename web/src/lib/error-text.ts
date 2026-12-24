/** What to show of something that was thrown. */
export function errorText(cause: unknown, fallback?: string): string {
  return cause instanceof Error ? cause.message : (fallback ?? String(cause));
}
