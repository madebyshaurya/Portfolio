"use client";

import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  accentFor,
  clientToZone,
  fullCountryLabel,
  isValidCountry,
  measurePageRects,
  resolvePresenceUrl,
  shortCountryLabel,
  toFlag,
  zoneToClient,
  type ActiveZone,
  type CountryCount,
  type PageRects,
  type ServerMessage,
} from "./protocol";

type PeerMeta = {
  id: string;
  cc: string;
};

type PeerPhysics = {
  id: string;
  cc: string;
  z: ActiveZone;
  u: number;
  v: number;
  x: number;
  y: number;
  vx: number;
  vy: number;
  tx: number;
  ty: number;
  angle: number;
  opacity: number;
  inView: boolean;
  initialized: boolean;
  lastMoveAt: number;
};

type RippleItem = {
  seq: number;
  x: number;
  y: number;
  color: string;
};

const SEND_INTERVAL_MS = 33; // ~30 Hz max outbound when peers are present
const SEND_DEADZONE_PX = 1.5;
const IDLE_DIM_MS = 4_500;
const IDLE_HIDE_MS = 10_000;
const PROXIMITY_PX = 36;
const SPRING_K = 290;
const SPRING_D = 32; // critically damped (~2 * sqrt(290) = 34)
const RIPPLE_MS = 460;
const STORAGE_KEY = "shauryag:cursors";
const MAX_VISIBLE_FLAGS = 4;
const MAX_CARD_COUNTRIES = 6;

function GlobeGlyph({ size = 12 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.35"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
      focusable="false"
      className="shrink-0 opacity-80"
    >
      <circle cx="8" cy="8" r="5.8" />
      <path d="M2.4 8h11.2M8 2.2c1.6 1.7 2.4 3.6 2.4 5.8S9.6 12.1 8 13.8C6.4 12.1 5.6 10.2 5.6 8S6.4 3.9 8 2.2Z" />
    </svg>
  );
}

/**
 * Real-time multiplayer presence and live country-tagged cursors over
 * PartyServer (Cloudflare Durable Objects).
 *
 * Mounts:
 * 1. A whisper-minimal translucent glass pill in the bottom-right corner of the
 *    dappled hero card (bookend twin of the Golden Gate's SF weather pill) that
 *    expands into a live country list + cursor visibility toggle; and
 * 2. A demand-driven, zero-idle-CPU spring cursor overlay portaled to body,
 *    mapped in semantic page coordinates so cursors align to the exact leaf,
 *    essay word, or Golden Gate tower across screen sizes and scroll offsets.
 */
export function LivePresence() {
  const [connected, setConnected] = useState(false);
  const [heroReady, setHeroReady] = useState(false);
  const [onlineCount, setOnlineCount] = useState(0);
  const [countries, setCountries] = useState<CountryCount[]>([]);
  const [selfCountry, setSelfCountry] = useState("XX");
  const [peerList, setPeerList] = useState<PeerMeta[]>([]);
  const [ripples, setRipples] = useState<RippleItem[]>([]);
  const [showCursors, setShowCursors] = useState(true);

  // expandable badge state (identical interaction contract to SfBadge)
  const [pinned, setPinned] = useState(false);
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const [heroActive, setHeroActive] = useState(true);
  const id = useId();
  const rootRef = useRef<HTMLDivElement>(null);
  const btnRef = useRef<HTMLButtonElement>(null);

  // mutable refs for 60 fps demand-driven physics with zero React re-renders per frame
  const peersRef = useRef<Map<string, PeerPhysics>>(new Map());
  const domRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const rectsRef = useRef<PageRects | null>(null);
  const rafRef = useRef(0);
  const lastFrameRef = useRef(0);
  const idleTimerRef = useRef(0);
  const rippleSeqRef = useRef(0);
  const reducedRef = useRef(false);
  const showCursorsRef = useRef(true);
  const onlineCountRef = useRef(0);
  const lastLocalPtrRef = useRef<{ x: number; y: number; active: boolean }>({ x: 0, y: 0, active: false });
  const wsRef = useRef<WebSocket | null>(null);

  const badgeVisible = connected && heroReady && onlineCount > 0;
  const open = badgeVisible && heroActive && (pinned || hovered || focused);

  useEffect(() => {
    const raf = window.requestAnimationFrame(() => {
      try {
        if (window.sessionStorage.getItem(STORAGE_KEY) === "off") {
          setShowCursors(false);
          showCursorsRef.current = false;
        }
      } catch {
        /* ignore */
      }
    });
    return () => window.cancelAnimationFrame(raf);
  }, []);

  // fade the badge in smoothly ONLY once the dappled hero begins developing
  useEffect(() => {
    const hero = document.querySelector<HTMLElement>("[data-hero-frame]");
    if (!hero) return;

    const syncPhase = () => {
      const phase = hero.querySelector("[data-phase]")?.getAttribute("data-phase");
      setHeroReady(phase === "developing" || phase === "developed");
    };
    syncPhase();

    const mo = new MutationObserver(syncPhase);
    mo.observe(hero, { subtree: true, childList: true, attributes: true, attributeFilter: ["data-phase"] });

    const io = new IntersectionObserver(
      ([entry]) => {
        const vis = !!entry?.isIntersecting && entry.intersectionRatio >= 0.15;
        setHeroActive(vis);
        if (!vis) {
          setPinned(false);
          setHovered(false);
          setFocused(false);
        }
      },
      { threshold: [0, 0.15] },
    );
    io.observe(hero);

    return () => {
      mo.disconnect();
      io.disconnect();
    };
  }, []);

  // Escape & outside pointerdown dismissal for the expanded presence card
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      setPinned(false);
      setHovered(false);
      setFocused(false);
      if (rootRef.current?.contains(document.activeElement) && document.activeElement !== btnRef.current) {
        btnRef.current?.focus();
      }
    };
    const onDown = (e: PointerEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) {
        setPinned(false);
        setHovered(false);
        setFocused(false);
      }
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onDown);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onDown);
    };
  }, [open]);

  const syncPeerList = useCallback(() => {
    const next: PeerMeta[] = [];
    for (const p of peersRef.current.values()) {
      next.push({ id: p.id, cc: p.cc });
    }
    setPeerList(next);
  }, []);

  const scheduleIdleCheck = useCallback((wake: () => void) => {
    window.clearTimeout(idleTimerRef.current);
    idleTimerRef.current = 0;
    if (peersRef.current.size === 0 || !showCursorsRef.current) return;
    const now = performance.now();
    let soonest = Infinity;
    for (const p of peersRef.current.values()) {
      const age = now - p.lastMoveAt;
      if (age < IDLE_DIM_MS) soonest = Math.min(soonest, IDLE_DIM_MS - age + 20);
      else if (age < IDLE_HIDE_MS) soonest = Math.min(soonest, IDLE_HIDE_MS - age + 20);
    }
    if (Number.isFinite(soonest)) {
      idleTimerRef.current = window.setTimeout(wake, Math.max(80, soonest));
    }
  }, []);

  // single demand-driven rAF spring integrator; self-stops at 0 rAF/s once all cursors settle
  const wakeSpringRef = useRef<() => void>(() => {});
  useEffect(() => {
    const step = (now: number) => {
      rafRef.current = 0;
      if (document.hidden || !showCursorsRef.current || peersRef.current.size === 0) return;

      const dt = lastFrameRef.current > 0 ? Math.min(0.05, Math.max(0.001, (now - lastFrameRef.current) / 1000)) : 1 / 60;
      lastFrameRef.current = now;

      const reduced = reducedRef.current;
      let anyBusy = false;

      for (const peer of peersRef.current.values()) {
        const el = domRefs.current.get(peer.id);
        if (!el) {
          anyBusy = true;
          continue;
        }

        if (!peer.initialized) {
          peer.x = peer.tx;
          peer.y = peer.ty;
          peer.vx = 0;
          peer.vy = 0;
          peer.angle = 0;
          peer.initialized = true;
        } else if (reduced) {
          peer.x = peer.tx;
          peer.y = peer.ty;
          peer.vx = 0;
          peer.vy = 0;
          peer.angle = 0;
        } else {
          const ax = (peer.tx - peer.x) * SPRING_K - peer.vx * SPRING_D;
          const ay = (peer.ty - peer.y) * SPRING_K - peer.vy * SPRING_D;
          peer.vx += ax * dt;
          peer.vy += ay * dt;
          peer.x += peer.vx * dt;
          peer.y += peer.vy * dt;
          const targetAngle = Math.max(-5.5, Math.min(5.5, peer.vx * 0.011));
          peer.angle += (targetAngle - peer.angle) * Math.min(1, dt * 14);
        }

        const age = now - peer.lastMoveAt;
        const ptr = lastLocalPtrRef.current;
        const near = ptr.active && Math.hypot(ptr.x - peer.x, ptr.y - peer.y) <= PROXIMITY_PX;
        const baseOpacity = near ? 0.96 : 0.72;
        const targetOpacity = !peer.inView ? 0 : age >= IDLE_HIDE_MS ? 0 : age >= IDLE_DIM_MS ? (near ? 0.9 : 0.34) : baseOpacity;
        peer.opacity += (targetOpacity - peer.opacity) * Math.min(1, dt * (targetOpacity > peer.opacity ? 12 : 5.5));
        if (Math.abs(targetOpacity - peer.opacity) < 0.008) peer.opacity = targetOpacity;

        const dx = Math.abs(peer.tx - peer.x);
        const dy = Math.abs(peer.ty - peer.y);
        const speed = Math.hypot(peer.vx, peer.vy);
        if (dx < 0.12 && dy < 0.12 && speed < 1.5) {
          peer.x = peer.tx;
          peer.y = peer.ty;
          peer.vx = 0;
          peer.vy = 0;
          peer.angle = 0;
        } else {
          anyBusy = true;
        }
        if (Math.abs(targetOpacity - peer.opacity) > 0.008 || Math.abs(peer.angle) > 0.08) {
          anyBusy = true;
        }

        el.style.transform = `translate3d(${peer.x.toFixed(2)}px, ${peer.y.toFixed(2)}px, 0)`;
        el.style.opacity = peer.opacity.toFixed(3);
        const wasNear = el.dataset.near === "1";
        if (near !== wasNear) {
          if (near) el.dataset.near = "1";
          else delete el.dataset.near;
        }
        const arrow = el.firstElementChild as HTMLElement | null;
        if (arrow) {
          arrow.style.transform = peer.angle === 0 ? "" : `rotate(${peer.angle.toFixed(2)}deg)`;
        }
      }

      if (anyBusy) {
        rafRef.current = window.requestAnimationFrame(step);
      } else {
        lastFrameRef.current = 0;
        scheduleIdleCheck(() => wakeSpringRef.current());
      }
    };

    const wake = () => {
      if (rafRef.current || document.hidden || !showCursorsRef.current || peersRef.current.size === 0) return;
      lastFrameRef.current = performance.now();
      rafRef.current = window.requestAnimationFrame(step);
    };
    wakeSpringRef.current = wake;

    return () => {
      window.cancelAnimationFrame(rafRef.current);
      rafRef.current = 0;
      window.clearTimeout(idleTimerRef.current);
    };
  }, [scheduleIdleCheck]);

  // WebSocket lifecycle + semantic page coordinate sync
  useEffect(() => {
    const url = resolvePresenceUrl();
    if (!url) return;

    let dead = false;
    let reconnectTimer = 0;
    let flushTimer = 0;
    let attempt = 0;
    let lastSentAt = 0;
    let lastSentX = -9999;
    let lastSentY = -9999;
    const rippleTimers = new Set<number>();

    const reduceMq = window.matchMedia("(prefers-reduced-motion: reduce)");
    reducedRef.current = reduceMq.matches;
    const onReduceChange = () => {
      reducedRef.current = reduceMq.matches;
    };
    reduceMq.addEventListener("change", onReduceChange);

    const refreshRects = () => {
      const r = measurePageRects();
      rectsRef.current = r;
      let anyVisibleChange = false;
      for (const peer of peersRef.current.values()) {
        const pt = zoneToClient(peer.z, peer.u, peer.v, r);
        if (!pt) {
          peer.inView = false;
          anyVisibleChange = true;
          continue;
        }
        peer.tx = pt.x;
        peer.ty = pt.y;
        peer.inView = pt.inView;
        // snap vertically on scroll so remote cursors stay glued to the page without rubber-banding
        if (peer.initialized) {
          peer.x = pt.x;
          peer.y = pt.y;
          peer.vx = 0;
          peer.vy = 0;
        }
        anyVisibleChange = true;
      }
      if (anyVisibleChange) wakeSpringRef.current();
    };
    refreshRects();

    const sendJson = (payload: object) => {
      const ws = wsRef.current;
      if (ws && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify(payload));
      }
    };

    const sendPointerNow = (clientX: number, clientY: number, kind: "m" | "k", force = false) => {
      if (onlineCountRef.current <= 1 && !force) return;
      const r = rectsRef.current ?? measurePageRects();
      rectsRef.current = r;
      const mapped = clientToZone(clientX, clientY, r);
      if (!mapped) return;
      sendJson({
        t: kind,
        z: mapped.z,
        u: Math.round(mapped.u * 10_000) / 10_000,
        v: Math.round(mapped.v * 10_000) / 10_000,
      });
    };

    const upsertPeer = (id: string, cc: string, z: ActiveZone, u: number, v: number, seenAt: number) => {
      const r = rectsRef.current ?? measurePageRects();
      rectsRef.current = r;
      const pt = zoneToClient(z, u, v, r);
      if (!pt) return;

      const existing = peersRef.current.get(id);
      if (existing) {
        existing.cc = cc;
        existing.z = z;
        existing.u = u;
        existing.v = v;
        existing.tx = pt.x;
        existing.ty = pt.y;
        existing.inView = pt.inView;
        existing.lastMoveAt = seenAt;
      } else {
        peersRef.current.set(id, {
          id,
          cc,
          z,
          u,
          v,
          x: pt.x,
          y: pt.y,
          vx: 0,
          vy: 0,
          tx: pt.x,
          ty: pt.y,
          angle: 0,
          opacity: 0,
          inView: pt.inView,
          initialized: false,
          lastMoveAt: seenAt,
        });
        syncPeerList();
      }
      wakeSpringRef.current();
    };

    const removePeer = (id: string) => {
      if (!peersRef.current.delete(id)) return;
      domRefs.current.delete(id);
      syncPeerList();
      if (peersRef.current.size === 0) {
        window.cancelAnimationFrame(rafRef.current);
        rafRef.current = 0;
        window.clearTimeout(idleTimerRef.current);
      }
    };

    const spawnRipple = (id: string, z: ActiveZone, u: number, v: number) => {
      if (!showCursorsRef.current || reducedRef.current || document.hidden) return;
      const r = rectsRef.current ?? measurePageRects();
      const pt = zoneToClient(z, u, v, r);
      if (!pt || !pt.inView) return;
      const seq = ++rippleSeqRef.current;
      const color = accentFor(id);
      setRipples((prev) => [...prev.slice(-6), { seq, x: pt.x, y: pt.y, color }]);
      const t = window.setTimeout(() => {
        rippleTimers.delete(t);
        setRipples((prev) => prev.filter((item) => item.seq !== seq));
      }, RIPPLE_MS);
      rippleTimers.add(t);
    };

    const connect = () => {
      if (dead || document.hidden || !navigator.onLine) return;
      window.clearTimeout(reconnectTimer);
      reconnectTimer = 0;

      let ws: WebSocket;
      try {
        ws = new WebSocket(url);
      } catch {
        scheduleReconnect();
        return;
      }
      wsRef.current = ws;

      ws.addEventListener("open", () => {
        if (dead || wsRef.current !== ws) return;
        attempt = 0;
        setConnected(true);
      });

      ws.addEventListener("message", (ev) => {
        if (dead || typeof ev.data !== "string") return;
        let msg: ServerMessage;
        try {
          msg = JSON.parse(ev.data) as ServerMessage;
        } catch {
          return;
        }

        const now = performance.now();

        if (msg.t === "s") {
          const prevCount = onlineCountRef.current;
          onlineCountRef.current = Math.max(1, msg.n);
          setOnlineCount(Math.max(1, msg.n));
          setCountries(msg.p);
          setSelfCountry(msg.cc);

          peersRef.current.clear();
          const wallNow = Date.now();
          for (const [pid, p] of Object.entries(msg.c)) {
            if (p.z === 0 || p.z === 1 || p.z === 2) {
              const ageMs = Math.max(0, wallNow - p.a);
              upsertPeer(pid, p.cc, p.z, p.u, p.v, now - ageMs);
            }
          }
          syncPeerList();
          if (msg.n >= 2 && prevCount < 2 && lastLocalPtrRef.current.active) {
            sendPointerNow(lastLocalPtrRef.current.x, lastLocalPtrRef.current.y, "m", true);
          }
          return;
        }

        if (msg.t === "p") {
          const prevCount = onlineCountRef.current;
          onlineCountRef.current = Math.max(1, msg.n);
          setOnlineCount(Math.max(1, msg.n));
          setCountries(msg.p);
          if (msg.n >= 2 && prevCount <= 1 && lastLocalPtrRef.current.active) {
            sendPointerNow(lastLocalPtrRef.current.x, lastLocalPtrRef.current.y, "m", true);
          }
          return;
        }

        if (msg.t === "m") {
          upsertPeer(msg.id, msg.cc, msg.z, msg.u, msg.v, now);
          return;
        }

        if (msg.t === "k") {
          upsertPeer(msg.id, msg.cc, msg.z, msg.u, msg.v, now);
          spawnRipple(msg.id, msg.z, msg.u, msg.v);
          return;
        }

        if (msg.t === "a" || msg.t === "l") {
          removePeer(msg.id);
        }
      });

      ws.addEventListener("close", () => {
        if (wsRef.current === ws) wsRef.current = null;
        if (dead) return;
        setConnected(false);
        peersRef.current.clear();
        domRefs.current.clear();
        syncPeerList();
        scheduleReconnect();
      });

      ws.addEventListener("error", () => {
        // close fires right after error and handles backoff reconnect
      });
    };

    const scheduleReconnect = () => {
      if (dead || reconnectTimer || document.hidden || !navigator.onLine) return;
      const base = Math.min(10_000, 600 * 2 ** Math.min(attempt, 5));
      attempt++;
      const jitter = Math.round(Math.random() * 350);
      reconnectTimer = window.setTimeout(() => {
        reconnectTimer = 0;
        connect();
      }, base + jitter);
    };

    const flushMove = () => {
      flushTimer = 0;
      if (dead || onlineCountRef.current <= 1 || !lastLocalPtrRef.current.active) return;
      const { x, y } = lastLocalPtrRef.current;
      if (Math.hypot(x - lastSentX, y - lastSentY) < SEND_DEADZONE_PX) return;
      lastSentAt = performance.now();
      lastSentX = x;
      lastSentY = y;
      sendPointerNow(x, y, "m");
    };

    const onPointerMove = (e: PointerEvent) => {
      if (e.pointerType === "touch") return;
      lastLocalPtrRef.current = { x: e.clientX, y: e.clientY, active: true };
      // wake proximity hover label check when moving near any settled remote cursor
      if (peersRef.current.size > 0 && showCursorsRef.current) {
        for (const peer of peersRef.current.values()) {
          const el = domRefs.current.get(peer.id);
          const near = Math.hypot(e.clientX - peer.x, e.clientY - peer.y) <= PROXIMITY_PX;
          if (near !== (el?.dataset.near === "1")) {
            wakeSpringRef.current();
            break;
          }
        }
      }
      if (onlineCountRef.current <= 1) return;
      const now = performance.now();
      const elapsed = now - lastSentAt;
      if (elapsed < SEND_INTERVAL_MS) {
        if (!flushTimer) flushTimer = window.setTimeout(flushMove, SEND_INTERVAL_MS - elapsed);
        return;
      }
      if (Math.hypot(e.clientX - lastSentX, e.clientY - lastSentY) < SEND_DEADZONE_PX) return;
      window.clearTimeout(flushTimer);
      flushTimer = 0;
      lastSentAt = now;
      lastSentX = e.clientX;
      lastSentY = e.clientY;
      sendPointerNow(e.clientX, e.clientY, "m");
    };

    const onPointerDown = (e: PointerEvent) => {
      if (e.button !== 0 && e.pointerType !== "touch") return;
      lastLocalPtrRef.current = { x: e.clientX, y: e.clientY, active: true };
      if (onlineCountRef.current <= 1) return;
      window.clearTimeout(flushTimer);
      flushTimer = 0;
      lastSentAt = performance.now();
      lastSentX = e.clientX;
      lastSentY = e.clientY;
      sendPointerNow(e.clientX, e.clientY, "k");
    };

    const onAway = () => {
      window.clearTimeout(flushTimer);
      flushTimer = 0;
      lastLocalPtrRef.current.active = false;
      sendJson({ t: "a" });
    };

    const onVisChange = () => {
      if (document.hidden) {
        onAway();
        window.cancelAnimationFrame(rafRef.current);
        rafRef.current = 0;
      } else {
        refreshRects();
        if (!wsRef.current || wsRef.current.readyState === WebSocket.CLOSED) {
          attempt = 0;
          connect();
        }
      }
    };

    const onOnline = () => {
      attempt = 0;
      if (!wsRef.current || wsRef.current.readyState === WebSocket.CLOSED) connect();
    };

    connect();
    window.addEventListener("pointermove", onPointerMove, { passive: true });
    window.addEventListener("pointerdown", onPointerDown, { passive: true });
    document.addEventListener("pointerleave", onAway, { passive: true });
    window.addEventListener("blur", onAway);
    window.addEventListener("scroll", refreshRects, { passive: true });
    window.addEventListener("resize", refreshRects, { passive: true });
    document.addEventListener("visibilitychange", onVisChange);
    window.addEventListener("online", onOnline);

    return () => {
      dead = true;
      window.clearTimeout(reconnectTimer);
      window.clearTimeout(flushTimer);
      window.cancelAnimationFrame(rafRef.current);
      rafRef.current = 0;
      window.clearTimeout(idleTimerRef.current);
      for (const t of rippleTimers) window.clearTimeout(t);
      rippleTimers.clear();
      reduceMq.removeEventListener("change", onReduceChange);
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("pointerleave", onAway);
      window.removeEventListener("blur", onAway);
      window.removeEventListener("scroll", refreshRects);
      window.removeEventListener("resize", refreshRects);
      document.removeEventListener("visibilitychange", onVisChange);
      window.removeEventListener("online", onOnline);
      wsRef.current?.close(1000, "unmount");
      wsRef.current = null;
    };
  }, [syncPeerList]);

  const toggleCursors = () => {
    setShowCursors((prev) => {
      const next = !prev;
      showCursorsRef.current = next;
      try {
        window.sessionStorage.setItem(STORAGE_KEY, next ? "on" : "off");
      } catch {
        /* ignore */
      }
      if (next) {
        wakeSpringRef.current();
      } else {
        window.cancelAnimationFrame(rafRef.current);
        rafRef.current = 0;
      }
      return next;
    });
  };

  const validCountries = useMemo(() => countries.filter((c) => isValidCountry(c.c)), [countries]);
  const visibleFlags = validCountries.slice(0, MAX_VISIBLE_FLAGS);
  const extraFlagCount = Math.max(0, validCountries.length - visibleFlags.length);
  const cardCountries = countries.slice(0, MAX_CARD_COUNTRIES);
  const extraCardCountries = Math.max(0, countries.length - cardCountries.length);

  return (
    <>
      {/* whisper-minimal bottom-right live presence pill on the dappled hero card */}
      <div
        ref={rootRef}
        data-presence-badge=""
        data-open={open || undefined}
        inert={!badgeVisible}
        onClick={(e) => e.stopPropagation()}
        onDoubleClick={(e) => e.stopPropagation()}
        onPointerDown={(e) => e.stopPropagation()}
        onPointerMove={(e) => e.stopPropagation()}
        onPointerEnter={(e) => {
          if (e.pointerType !== "touch") setHovered(true);
        }}
        onPointerLeave={() => setHovered(false)}
        onBlur={(e) => {
          if (!rootRef.current?.contains(e.relatedTarget as Node | null)) {
            setFocused(false);
            setPinned(false);
          }
        }}
        className={`absolute bottom-2 right-2 isolate z-10 transition-opacity duration-700 ease-out sm:bottom-4 sm:right-4 print:hidden ${
          badgeVisible ? "opacity-100" : "pointer-events-none opacity-0"
        }`}
      >
        {/* expandable frosted presence card growing cleanly upward */}
        <div
          id={id}
          role="region"
          aria-label="Live visitors by country"
          inert={!open}
          className={`absolute bottom-full right-0 mb-2 w-[216px] max-w-[calc(100vw-1.5rem)] origin-bottom-right rounded-xl bg-zinc-950/76 px-3.5 py-2.5 text-white/95 shadow-[0_0_0_1px_rgb(255_255_255/0.14),0_16px_38px_-12px_rgb(0_0_0/0.55)] backdrop-blur-xl transition-[opacity,transform,filter] duration-[220ms] ease-[cubic-bezier(0.22,1,0.36,1)] ${
            open
              ? "translate-y-0 scale-100 opacity-100 blur-0"
              : "pointer-events-none translate-y-1 scale-[0.95] opacity-0 blur-[2px]"
          }`}
        >
          {/* header line */}
          <div className="flex items-center justify-between gap-2 text-[11px] leading-4">
            <span className="inline-flex items-center gap-1.5 font-medium tracking-[0.01em] text-white/90">
              <span
                aria-hidden
                className="size-[6px] rounded-full bg-emerald-400/85 shadow-[0_0_6px_rgb(52_211_153/0.65)]"
              />
              <span>here right now</span>
            </span>
            <span className="tabular-nums text-white/60">{onlineCount} online</span>
          </div>

          {/* country rows */}
          <ul role="list" className="mt-2 space-y-1 text-[12px] leading-4">
            {cardCountries.map((item) => {
              const flag = toFlag(item.c);
              const isYou = item.c === selfCountry && isValidCountry(selfCountry);
              return (
                <li key={item.c} className="flex items-center justify-between gap-2">
                  <span className="inline-flex min-w-0 items-center gap-1.5 text-white/90">
                    {flag ? (
                      <span aria-hidden className="text-[12.5px] leading-none">
                        {flag}
                      </span>
                    ) : (
                      <GlobeGlyph size={12} />
                    )}
                    <span className="truncate">{fullCountryLabel(item.c)}</span>
                    {isYou && <span className="shrink-0 text-[10.5px] text-white/45">you</span>}
                  </span>
                  <span className="shrink-0 tabular-nums text-white/60">{item.n}</span>
                </li>
              );
            })}
            {extraCardCountries > 0 && (
              <li className="text-[11px] text-white/50">+{extraCardCountries} more</li>
            )}
          </ul>

          {/* quiet cursor visibility toggle */}
          <div className="mt-2 flex items-center justify-between border-t border-white/10 pt-2 text-[11px] leading-4">
            <span className="text-white/60">live cursors</span>
            <button
              type="button"
              role="switch"
              aria-checked={showCursors}
              onClick={toggleCursors}
              className="cursor-pointer rounded-full bg-white/10 px-2 py-0.5 text-[11px] text-white/90 transition-colors duration-150 hover:bg-white/18 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
            >
              {showCursors ? "on" : "off"}
            </button>
          </div>
        </div>

        {/* resting translucent glass pill */}
        <button
          ref={btnRef}
          type="button"
          aria-expanded={open}
          aria-controls={id}
          aria-label={`${onlineCount} ${onlineCount === 1 ? "person" : "people"} online right now`}
          onClick={(e) => {
            e.stopPropagation();
            setFocused(false);
            if (pinned) {
              setPinned(false);
              setHovered(false);
            } else {
              setPinned(true);
            }
          }}
          onFocus={(e) => {
            if (e.currentTarget.matches(":focus-visible")) setFocused(true);
          }}
          className="relative inline-flex cursor-pointer items-center gap-1.5 rounded-full bg-zinc-950/24 px-2.5 py-1 text-[12px] leading-4 text-white/95 shadow-[0_0_0_1px_rgb(255_255_255/0.14),0_6px_20px_-6px_rgb(0_0_0/0.28)] backdrop-blur-md transition-[background-color,transform] duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] after:absolute after:-inset-1.5 after:content-[''] hover:bg-zinc-950/38 motion-safe:active:scale-[0.97] focus-visible:shadow-[0_0_0_4px_rgb(255_255_255/0.88)] focus-visible:outline-2 focus-visible:outline-offset-0 focus-visible:outline-zinc-900"
        >
          <span
            aria-hidden
            className="size-[5.5px] shrink-0 rounded-full bg-emerald-400/90 shadow-[0_0_6px_rgb(52_211_153/0.75)]"
          />
          <span className="tabular-nums">{onlineCount}</span>
          {visibleFlags.length > 0 && (
            <>
              <span aria-hidden className="text-white/45">
                ·
              </span>
              <span className="inline-flex items-center gap-1 text-[12px] leading-none">
                {visibleFlags.map((item) => (
                  <span key={item.c} aria-hidden>
                    {toFlag(item.c)}
                  </span>
                ))}
                {extraFlagCount > 0 && <span className="text-[11px] tabular-nums text-white/70">+{extraFlagCount}</span>}
              </span>
            </>
          )}
        </button>
      </div>

      {/* demand-driven live multiplayer cursor & click ripple overlay */}
      {showCursors &&
        (peerList.length > 0 || ripples.length > 0) &&
        typeof document !== "undefined" &&
        createPortal(
          <div aria-hidden data-live-cursors="" className="pointer-events-none fixed inset-0 z-40 overflow-hidden print:hidden">
            {ripples.map((rp) => (
              <span
                key={rp.seq}
                className="presence-ripple pointer-events-none absolute left-0 top-0 rounded-full"
                style={{
                  transform: `translate3d(${rp.x.toFixed(1)}px, ${rp.y.toFixed(1)}px, 0)`,
                  borderColor: rp.color,
                }}
              />
            ))}
            {peerList.map((peer) => {
              const color = accentFor(peer.id);
              const flag = toFlag(peer.cc);
              const label = shortCountryLabel(peer.cc);
              return (
                <div
                  key={peer.id}
                  data-remote-cursor={peer.cc}
                  ref={(el) => {
                    if (el) {
                      domRefs.current.set(peer.id, el);
                      wakeSpringRef.current();
                    } else {
                      domRefs.current.delete(peer.id);
                    }
                  }}
                  className="group pointer-events-none absolute left-0 top-0 select-none will-change-transform"
                  style={{ opacity: 0, transform: "translate3d(-999px, -999px, 0)" }}
                >
                  {/* delicate color-coded architectural pointer with whisper white halo */}
                  <div className="origin-top-left">
                    <svg
                      width="14"
                      height="16"
                      viewBox="0 0 17 19"
                      fill="none"
                      className="block drop-shadow-[0_1px_2px_rgb(0_0_0/0.16)]"
                    >
                      <path
                        d="M1.6 1.4 14.5 10.6l-5.7.9-2.8 5.4-4.4-15.5Z"
                        fill={color}
                        fillOpacity="0.88"
                        stroke="#ffffff"
                        strokeOpacity="0.92"
                        strokeWidth="1.45"
                        strokeLinejoin="round"
                      />
                    </svg>
                  </div>
                  {/* quiet flag only at rest; hovering nearby gently blooms the color-tinted country label */}
                  <div className="ml-[10px] -mt-[3px] flex items-center gap-1">
                    <span className="inline-flex items-center justify-center text-[11px] leading-none drop-shadow-[0_1px_2px_rgb(0_0_0/0.18)]">
                      {flag || <GlobeGlyph size={10.5} />}
                    </span>
                    <span
                      style={{ backgroundColor: color }}
                      className="inline-block whitespace-nowrap rounded-full px-1.5 py-[1.5px] text-[10px] font-medium leading-[13px] tracking-[0.01em] text-white/95 opacity-0 shadow-[0_0_0_1px_rgb(255_255_255/0.35),0_4px_12px_-4px_rgb(0_0_0/0.28)] transition-[opacity,transform] duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] -translate-x-1 scale-95 group-data-[near=1]:translate-x-0 group-data-[near=1]:scale-100 group-data-[near=1]:opacity-95"
                    >
                      {label}
                    </span>
                  </div>
                </div>
              );
            })}
          </div>,
          document.body,
        )}
    </>
  );
}
