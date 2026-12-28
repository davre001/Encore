import { NextResponse } from "next/server";

export const dynamic = "force-dynamic";

type NodeProbe = {
  url: string;
  ok: boolean;
  status: number;
  latencyMs: number;
  instanceId: string | null;
  workers: number | null;
};

function readBackendUrls(): string[] {
  const raw =
    process.env.BACKEND_URLS ||
    process.env.NEXT_PUBLIC_BACKEND_URLS ||
    process.env.NEXT_PUBLIC_BACKEND_URL ||
    "http://127.0.0.1:5000";

  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of raw.split(",")) {
    const cleaned = part.trim().replace(/\/+$/, "");
    if (!cleaned || seen.has(cleaned)) continue;
    seen.add(cleaned);
    out.push(cleaned);
  }
  return out.length > 0 ? out : ["http://127.0.0.1:5000"];
}

async function probeNode(url: string): Promise<NodeProbe> {
  const started = Date.now();
  try {
    const res = await fetch(`${url}/api/health/live`, {
      cache: "no-store",
      signal: AbortSignal.timeout(3000),
    });
    const latencyMs = Math.max(0, Date.now() - started);
    let instanceId: string | null = res.headers.get("x-encore-instance");
    let workers: number | null = null;
    try {
      const data = (await res.json()) as { instanceId?: string; workers?: number };
      if (data?.instanceId) instanceId = data.instanceId;
      if (typeof data?.workers === "number") workers = data.workers;
    } catch {
      /* ignore non-json bodies */
    }
    return {
      url,
      ok: res.ok,
      status: res.status,
      latencyMs,
      instanceId,
      workers,
    };
  } catch {
    return {
      url,
      ok: false,
      status: 0,
      latencyMs: Math.max(0, Date.now() - started),
      instanceId: null,
      workers: null,
    };
  }
}

export async function GET() {
  const urls = readBackendUrls();
  const nodes = await Promise.all(urls.map(probeNode));
  const healthyCount = nodes.filter((n) => n.ok).length;

  return NextResponse.json(
    {
      strategy: "least-active-round-robin",
      multiNode: nodes.length > 1,
      healthyCount,
      totalCount: nodes.length,
      nodes,
    },
    { headers: { "Cache-Control": "no-store" } },
  );
}
