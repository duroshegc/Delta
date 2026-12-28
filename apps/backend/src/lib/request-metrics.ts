/** How fast this server answers. Kept in memory: each server knows only itself. */

const KEEP = 2000;
const since = new Date();
let requests = 0;
let failed = 0;
const recent: number[] = [];
const failures = new Map<string, number>();

export function recordRequest(route: string, status: number, ms: number): void {
  recent[requests % KEEP] = ms;
  requests += 1;
  if (status < 500) return;
  failed += 1;
  failures.set(route, (failures.get(route) ?? 0) + 1);
}

export function getRequestMetrics() {
  const sorted = [...recent].sort((a, b) => a - b);
  const at = (share: number) =>
    sorted.length ? Math.round(sorted[Math.ceil(sorted.length * share) - 1]!) : null;
  return {
    since,
    requests,
    p50: at(0.5),
    p95: at(0.95),
    p99: at(0.99),
    errorRate: requests ? failed / requests : null,
    endpointErrors: [...failures]
      .map(([label, value]) => ({ label, value }))
      .sort((a, b) => b.value - a.value)
      .slice(0, 8),
  };
}
