/**
 * Health-aware client-side load balancer for Encore API backends.
 *
 * When a single backend URL is configured (default local dev or single Render
 * service behind Render's built-in load balancer), requests continue flowing
 * through the Next.js `/api` rewrite proxy untouched.
 *
 * When multiple backend origins are supplied via `NEXT_PUBLIC_BACKEND_URLS`
 * (comma-separated), requests are distributed across healthy nodes using
 * least-active-requests with round-robin tie-breaking, latency tracking, and
 * automatic circuit-breaker failover on network errors or HTTP 429/502/503/504.
 */

export type BackendNodeSnapshot = {
  url: string;
  activeRequests: number;
  consecutiveFailures: number;
  cooldownUntil: number;
  avgLatencyMs: number | null;
  lastStatus: number | null;
  lastInstanceId: string | null;
};

type BackendNode = BackendNodeSnapshot;

const FAILOVER_STATUSES = new Set([429, 502, 503, 504]);
const RATE_LIMIT_COOLDOWN_MS = 15_000;
const FAILURE_COOLDOWN_STEPS_MS = [10_000, 30_000, 60_000];

function parseConfiguredBackends(): string[] {
  const multi = (process.env.NEXT_PUBLIC_BACKEND_URLS || "").trim();
  const single = (process.env.NEXT_PUBLIC_BACKEND_URL || "").trim();
  const rawList = multi
    ? multi.split(",")
    : single
      ? [single]
      : ["http://127.0.0.1:5000"];

  const cleaned: string[] = [];
  const seen = new Set<string>();
  for (const item of rawList) {
    const url = item.trim().replace(/\/+$/, "");
    if (!url || seen.has(url)) continue;
    seen.add(url);
    cleaned.push(url);
  }
  return cleaned.length > 0 ? cleaned : ["http://127.0.0.1:5000"];
}

const NODE_URLS = parseConfiguredBackends();
const NODES: BackendNode[] = NODE_URLS.map((url) => ({
  url,
  activeRequests: 0,
  consecutiveFailures: 0,
  cooldownUntil: 0,
  avgLatencyMs: null,
  lastStatus: null,
  lastInstanceId: null,
}));
let rrCursor = 0;

function findNode(url: string): BackendNode | undefined {
  return NODES.find((n) => n.url === url);
}

export function getConfiguredBackends(): string[] {
  return [...NODE_URLS];
}

export function isMultiBackendEnabled(): boolean {
  return NODES.length > 1;
}

export function selectBackendNode(excludeUrls?: Set<string>): BackendNode {
  const now = Date.now();
  const eligible = NODES.filter((n) => !excludeUrls?.has(n.url));
  const pool = eligible.length > 0 ? eligible : NODES;

  const healthy = pool.filter((n) => n.cooldownUntil <= now);
  const candidates = healthy.length > 0 ? healthy : pool;

  // Prefer healthy node with fewest active requests; tie-break round-robin.
  if (healthy.length > 0) {
    let best = candidates[rrCursor % candidates.length];
    let bestActive = best.activeRequests;
    const len = candidates.length;
    for (let i = 1; i < len; i += 1) {
      const candidate = candidates[(rrCursor + i) % len];
      if (candidate.activeRequests < bestActive) {
        best = candidate;
        bestActive = candidate.activeRequests;
      }
    }
    rrCursor = (rrCursor + 1) % NODES.length;
    return best;
  }

  // All nodes in cooldown: pick the one expiring soonest.
  return candidates.reduce((a, b) => (a.cooldownUntil <= b.cooldownUntil ? a : b));
}

export function recordNodeSuccess(
  url: string,
  latencyMs: number,
  instanceId?: string | null,
  status = 200,
): void {
  const node = findNode(url);
  if (!node) return;
  node.consecutiveFailures = 0;
  node.cooldownUntil = 0;
  node.lastStatus = status;
  if (instanceId) node.lastInstanceId = instanceId;
  node.avgLatencyMs =
    node.avgLatencyMs === null
      ? Math.round(latencyMs)
      : Math.round(node.avgLatencyMs * 0.7 + latencyMs * 0.3);
}

export function recordNodeFailure(url: string, status: number): void {
  const node = findNode(url);
  if (!node) return;
  node.lastStatus = status;
  node.consecutiveFailures += 1;
  const now = Date.now();
  if (status === 429) {
    node.cooldownUntil = now + RATE_LIMIT_COOLDOWN_MS;
    return;
  }
  if (node.consecutiveFailures >= 2 || status === 0) {
    const idx = Math.min(
      node.consecutiveFailures - 1,
      FAILURE_COOLDOWN_STEPS_MS.length - 1,
    );
    node.cooldownUntil = now + FAILURE_COOLDOWN_STEPS_MS[idx];
  }
}

function isReplayableBody(body: BodyInit | null | undefined): boolean {
  if (!body) return true;
  if (typeof ReadableStream !== "undefined" && body instanceof ReadableStream) {
    return false;
  }
  return true;
}

export async function fetchBalanced(
  apiPath: string,
  init?: RequestInit,
): Promise<Response> {
  const normalizedPath = apiPath.startsWith("/") ? apiPath : `/${apiPath}`;

  if (!isMultiBackendEnabled()) {
    return fetch(`/api${normalizedPath}`, init);
  }

  const canRetry = isReplayableBody(init?.body);
  const maxAttempts = canRetry ? Math.min(NODES.length, 3) : 1;
  const tried = new Set<string>();
  let lastError: unknown = null;
  let lastResponse: Response | null = null;

  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    const node = selectBackendNode(tried);
    tried.add(node.url);
    node.activeRequests += 1;
    const started = typeof performance !== "undefined" ? performance.now() : Date.now();

    try {
      const res = await fetch(`${node.url}/api${normalizedPath}`, init);
      const elapsed =
        (typeof performance !== "undefined" ? performance.now() : Date.now()) - started;
      const instanceId = res.headers.get("x-encore-instance");

      if (FAILOVER_STATUSES.has(res.status)) {
        recordNodeFailure(node.url, res.status);
        lastResponse = res;
        if (attempt + 1 < maxAttempts) continue;
        return res;
      }

      recordNodeSuccess(node.url, elapsed, instanceId, res.status);
      return res;
    } catch (err) {
      recordNodeFailure(node.url, 0);
      lastError = err;
      if (attempt + 1 >= maxAttempts) break;
    } finally {
      node.activeRequests = Math.max(0, node.activeRequests - 1);
    }
  }

  if (lastResponse) return lastResponse;
  throw lastError ?? new Error("All backend nodes are currently unreachable.");
}

export function getLoadBalancerStats(): BackendNodeSnapshot[] {
  return NODES.map((n) => ({ ...n }));
}
