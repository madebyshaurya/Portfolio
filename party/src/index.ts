import { Server, routePartykitRequest, type Connection, type ConnectionContext, type WSMessage } from "partyserver";

export interface Env {
  CursorRoom: DurableObjectNamespace<CursorRoom>;
}

/** Semantic page zone: 0 = dappled hero, 1 = story column, 2 = Golden Gate footer, -1 = away/hidden */
export type Zone = -1 | 0 | 1 | 2;

export interface PeerState {
  cc: string;
  city?: string;
  z: Zone;
  u: number;
  v: number;
  a: number;
}

export interface CountryCount {
  /** ISO-3166 alpha-2 country code (or "XX" when unknown) */
  c: string;
  /** Number of active visitors from this country */
  n: number;
}

const MAX_BROADCAST_CURSORS = 28;
const STALE_CURSOR_MS = 20 * 60_000; // idle readers still count; tabs that hide or leave send away
const MIN_MOVE_INTERVAL_MS = 28;
const MIN_CLICK_INTERVAL_MS = 120;
const MAX_PAYLOAD_BYTES = 256;

const ALLOWED_ORIGINS = [
  /^https:\/\/(www\.)?shauryag\.com$/i,
  /^https:\/\/[a-z0-9-]+\.vercel\.app$/i,
  /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i,
];

function isAllowedOrigin(origin: string | null): boolean {
  if (!origin) return true; // non-browser health/smoke tests
  return ALLOWED_ORIGINS.some((re) => re.test(origin));
}

function sanitizeCountry(raw: unknown): string {
  if (typeof raw !== "string") return "XX";
  const up = raw.trim().toUpperCase();
  return /^[A-Z]{2}$/.test(up) && up !== "T1" ? up : "XX";
}

function sanitizeCity(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim().slice(0, 48);
  return trimmed.length > 0 ? trimmed : undefined;
}

function clamp(n: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, n));
}

function round4(n: number): number {
  return Math.round(n * 10_000) / 10_000;
}

function parseZone(raw: unknown): Zone | null {
  if (raw === 0 || raw === 1 || raw === 2) return raw;
  return null;
}

export class CursorRoom extends Server<Env> {
  static options = { hibernate: true };

  // ephemeral per-isolate rate-limit stamps (safe to reset across hibernation)
  private lastMoveAt = new Map<string, number>();
  private lastClickAt = new Map<string, number>();

  private snapshotPresence(): { n: number; p: CountryCount[] } {
    let total = 0;
    const counts = new Map<string, number>();
    for (const conn of this.getConnections<PeerState>()) {
      total++;
      const cc = conn.state?.cc ?? "XX";
      counts.set(cc, (counts.get(cc) ?? 0) + 1);
    }
    const p: CountryCount[] = [...counts.entries()]
      .map(([c, n]) => ({ c, n }))
      .sort((a, b) => b.n - a.n || a.c.localeCompare(b.c));
    return { n: total, p };
  }

  private broadcastPresence(exclude?: string[]) {
    const { n, p } = this.snapshotPresence();
    this.broadcast(JSON.stringify({ t: "p", n, p }), exclude);
  }

  private activePeers(excludeId: string): Record<string, PeerState> {
    const now = Date.now();
    const entries: Array<[string, PeerState]> = [];
    for (const conn of this.getConnections<PeerState>()) {
      if (conn.id === excludeId) continue;
      const st = conn.state;
      if (!st || st.z === -1 || now - st.a > STALE_CURSOR_MS) continue;
      entries.push([conn.id, st]);
    }
    entries.sort((a, b) => b[1].a - a[1].a);
    return Object.fromEntries(entries.slice(0, MAX_BROADCAST_CURSORS));
  }

  onConnect(connection: Connection<PeerState>, ctx: ConnectionContext) {
    const url = new URL(ctx.request.url);
    const cf = (ctx.request as Request & { cf?: { country?: string; city?: string } }).cf;
    const edgeCountry = sanitizeCountry(ctx.request.headers.get("x-visitor-country") ?? cf?.country);
    const isLocalDev = url.hostname === "localhost" || url.hostname === "127.0.0.1";
    const devCountry = isLocalDev ? sanitizeCountry(url.searchParams.get("cc")) : "XX";
    const cc = devCountry !== "XX" ? devCountry : edgeCountry;
    const city = sanitizeCity(ctx.request.headers.get("x-visitor-city") ?? cf?.city);

    const initial: PeerState = { cc, city, z: -1, u: 0, v: 0, a: Date.now() };
    connection.setState(initial);

    const { n, p } = this.snapshotPresence();
    const c = this.activePeers(connection.id);

    connection.send(
      JSON.stringify({
        t: "s",
        id: connection.id,
        cc,
        city,
        n,
        p,
        c,
      }),
    );

    // announce updated presence to all existing visitors
    this.broadcastPresence([connection.id]);
  }

  onMessage(connection: Connection<PeerState>, message: WSMessage) {
    if (typeof message !== "string" || message.length > MAX_PAYLOAD_BYTES) return;

    let data: { t?: unknown; z?: unknown; u?: unknown; v?: unknown };
    try {
      data = JSON.parse(message) as { t?: unknown; z?: unknown; u?: unknown; v?: unknown };
    } catch {
      return;
    }

    const now = Date.now();
    const cur = connection.state ?? { cc: "XX", z: -1 as Zone, u: 0, v: 0, a: now };

    if (data.t === "m") {
      const prev = this.lastMoveAt.get(connection.id) ?? 0;
      if (now - prev < MIN_MOVE_INTERVAL_MS) return;

      const z = parseZone(data.z);
      if (z === null || typeof data.u !== "number" || typeof data.v !== "number") return;
      if (!Number.isFinite(data.u) || !Number.isFinite(data.v)) return;

      const u = round4(clamp(data.u, -3, 3));
      const v = round4(clamp(data.v, -0.2, 1.2));
      this.lastMoveAt.set(connection.id, now);

      connection.setState({ ...cur, z, u, v, a: now });
      this.broadcast(
        JSON.stringify({
          t: "m",
          id: connection.id,
          cc: cur.cc,
          z,
          u,
          v,
        }),
        [connection.id],
      );
      return;
    }

    if (data.t === "k") {
      const prev = this.lastClickAt.get(connection.id) ?? 0;
      if (now - prev < MIN_CLICK_INTERVAL_MS) return;

      const z = parseZone(data.z);
      if (z === null || typeof data.u !== "number" || typeof data.v !== "number") return;
      if (!Number.isFinite(data.u) || !Number.isFinite(data.v)) return;

      const u = round4(clamp(data.u, -3, 3));
      const v = round4(clamp(data.v, -0.2, 1.2));
      this.lastClickAt.set(connection.id, now);

      connection.setState({ ...cur, z, u, v, a: now });
      this.broadcast(
        JSON.stringify({
          t: "k",
          id: connection.id,
          cc: cur.cc,
          z,
          u,
          v,
        }),
        [connection.id],
      );
      return;
    }

    if (data.t === "a") {
      if (cur.z === -1) return;
      connection.setState({ ...cur, z: -1, a: now });
      this.broadcast(JSON.stringify({ t: "a", id: connection.id }), [connection.id]);
    }
  }

  onClose(connection: Connection<PeerState>) {
    this.lastMoveAt.delete(connection.id);
    this.lastClickAt.delete(connection.id);
    this.broadcast(JSON.stringify({ t: "l", id: connection.id }), [connection.id]);
    this.broadcastPresence([connection.id]);
  }

  onError(connection: Connection<PeerState>) {
    this.lastMoveAt.delete(connection.id);
    this.lastClickAt.delete(connection.id);
    this.broadcast(JSON.stringify({ t: "l", id: connection.id }), [connection.id]);
    this.broadcastPresence([connection.id]);
  }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === "/health") {
      const cf = (request as Request & { cf?: { country?: string } }).cf;
      return Response.json(
        { ok: true, service: "shauryag-cursors", country: sanitizeCountry(cf?.country) },
        { headers: { "Cache-Control": "no-store" } },
      );
    }

    const origin = request.headers.get("Origin");
    if (!isAllowedOrigin(origin)) {
      return new Response("Forbidden origin", { status: 403 });
    }

    // Preserve Cloudflare edge geo properties across PartyServer's internal Request clone
    const cf = (request as Request & { cf?: { country?: string; city?: string } }).cf;
    const edgeCountry = sanitizeCountry(cf?.country);
    const edgeCity = sanitizeCity(cf?.city);

    const routed = await routePartykitRequest(request, env, {
      onBeforeConnect(req) {
        const headers = new Headers(req.headers);
        if (edgeCountry !== "XX") headers.set("x-visitor-country", edgeCountry);
        if (edgeCity) headers.set("x-visitor-city", edgeCity);
        return new Request(req, { headers });
      },
    });

    return routed ?? new Response("Not found", { status: 404 });
  },
};
