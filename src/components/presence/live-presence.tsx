"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  accentFor,
  clientToZone,
  measurePageRects,
  resolvePresenceUrl,
  toFlag,
  zoneToClient,
  type ActiveZone,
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
  /** where it's drawn: the real spot, or pinned to the screen edge nearest them */
  sx: number;
  sy: number;
  inView: boolean;
  initialized: boolean;
  /** gone from the page, still fading out here; the loop drops them once they're clear */
  leaving: boolean;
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
const IDLE_DIM_MS = 8_000; // still reading: dim a little, never vanish while they're here
const PROXIMITY_PX = 36;
const EDGE_INSET_PX = 6; // off-screen visitors rest this far inside the screen edge
const EDGE_OPACITY = 0.5;
const GONE_OPACITY = 0.02; // a leaving cursor this faint is dropped
const SPRING_K = 290;
const SPRING_D = 32; // critically damped (~2 * sqrt(290) = 34)
const RIPPLE_MS = 460;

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
 * Other visitors' cursors, live, over PartyServer (Cloudflare Durable Objects).
 * Each is just a colour-coded pointer; bring your own cursor near one
 * and its flag and country open beside it. Someone reading another part of the
 * page rests faintly on the nearest screen edge, pointing toward them. No count,
 * no list. Cursors are mapped in semantic page coordinates, so they land on
 * the same leaf, word or tower across screen sizes and scroll offsets, and
 * the spring loop stops itself once they settle.
 */
export function LivePresence() {
  const [peerList, setPeerList] = useState<PeerMeta[]>([]);
  const [ripples, setRipples] = useState<RippleItem[]>([]);

  // mutable refs for the demand-driven spring loop; no React renders per frame
  const peersRef = useRef<Map<string, PeerPhysics>>(new Map());
  const domRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const rectsRef = useRef<PageRects | null>(null);
  const rafRef = useRef(0);
  const lastFrameRef = useRef(0);
  const idleTimerRef = useRef(0);
  const rippleSeqRef = useRef(0);
  const reducedRef = useRef(false);
  const onlineCountRef = useRef(0);
  const lastLocalPtrRef = useRef<{ x: number; y: number; active: boolean }>({ x: 0, y: 0, active: false });
  const wsRef = useRef<WebSocket | null>(null);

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
    if (peersRef.current.size === 0) return;
    const now = performance.now();
    let soonest = Infinity;
    for (const p of peersRef.current.values()) {
      const age = now - p.lastMoveAt;
      if (age < IDLE_DIM_MS) soonest = Math.min(soonest, IDLE_DIM_MS - age + 20);
    }
    if (Number.isFinite(soonest)) {
      idleTimerRef.current = window.setTimeout(wake, Math.max(80, soonest));
    }
  }, []);

  // single demand-driven rAF spring integrator; stops itself once every cursor settles
  const wakeSpringRef = useRef<() => void>(() => {});
  useEffect(() => {
    const step = (now: number) => {
      rafRef.current = 0;
      if (document.hidden || peersRef.current.size === 0) return;

      const dt = lastFrameRef.current > 0 ? Math.min(0.05, Math.max(0.001, (now - lastFrameRef.current) / 1000)) : 1 / 60;
      lastFrameRef.current = now;

      let anyBusy = false;
      let anyGone = false;

      for (const peer of peersRef.current.values()) {
        const el = domRefs.current.get(peer.id);
        if (!el) {
          anyBusy = true;
          continue;
        }

        const arriving = !peer.initialized;
        if (arriving) {
          peer.x = peer.tx;
          peer.y = peer.ty;
          peer.vx = 0;
          peer.vy = 0;
          peer.angle = 0;
          peer.initialized = true;
        } else {
          const ax = (peer.tx - peer.x) * SPRING_K - peer.vx * SPRING_D;
          const ay = (peer.ty - peer.y) * SPRING_K - peer.vy * SPRING_D;
          peer.vx += ax * dt;
          peer.vy += ay * dt;
          peer.x += peer.vx * dt;
          peer.y += peer.vy * dt;
          peer.angle = 0; // a macOS pointer never tilts
        }

        // off-screen visitors rest faintly on the nearest screen edge, pointing toward where they are
        const vw = rectsRef.current?.vw ?? window.innerWidth;
        const vh = rectsRef.current?.vh ?? window.innerHeight;
        peer.sx = Math.min(vw - EDGE_INSET_PX, Math.max(EDGE_INSET_PX, peer.x));
        peer.sy = Math.min(vh - EDGE_INSET_PX, Math.max(EDGE_INSET_PX, peer.y));
        const onEdge = peer.sx !== peer.x || peer.sy !== peer.y;
        const rot = !onEdge ? 0 : peer.y > vh - EDGE_INSET_PX ? 180 : peer.x > vw - EDGE_INSET_PX ? 90 : 0;

        const age = now - peer.lastMoveAt;
        const ptr = lastLocalPtrRef.current;
        const near = ptr.active && Math.hypot(ptr.x - peer.sx, ptr.y - peer.sy) <= PROXIMITY_PX;
        const targetOpacity = peer.leaving ? 0 : near ? 1 : onEdge ? EDGE_OPACITY : age < IDLE_DIM_MS ? 1 : 0.6;
        // leaving fades at the same rate as arriving; dimming is slower
        const rate = peer.leaving || targetOpacity > peer.opacity ? 12 : 5.5;
        peer.opacity += (targetOpacity - peer.opacity) * Math.min(1, dt * rate);
        if (Math.abs(targetOpacity - peer.opacity) < 0.008) peer.opacity = targetOpacity;
        if (peer.leaving && peer.opacity < GONE_OPACITY) {
          el.style.opacity = "0";
          peersRef.current.delete(peer.id);
          anyGone = true;
          continue;
        }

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

        el.style.transform = `translate3d(${peer.sx.toFixed(2)}px, ${peer.sy.toFixed(2)}px, 0)`;
        el.style.opacity = peer.opacity.toFixed(3);
        const wasNear = el.dataset.near === "1";
        if (near !== wasNear) {
          if (near) el.dataset.near = "1";
          else delete el.dataset.near;
        }
        const arrow = el.firstElementChild as HTMLElement | null;
        if (arrow) {
          const turn = rot !== 0 ? rot : peer.angle;
          // the arrow turns between directions (CSS transition), but one that just arrived already faces the right way
          arrow.style.transitionDuration = arriving ? "0s" : "";
          arrow.style.transform = turn === 0 ? "" : `rotate(${turn.toFixed(2)}deg)`;
        }
        // keep the country label on screen: flip it left near the right edge, lift it at the bottom edge
        const label = el.lastElementChild as HTMLElement | null;
        if (label && label !== arrow) {
          const lx = peer.sx > vw - 48 ? `calc(-100% - ${rot === 0 ? 14 : 36}px)` : "0px";
          const ly = rot === 180 ? "-40px" : "0px";
          const key = `${lx} ${ly}`;
          if (label.dataset.at !== key) {
            label.dataset.at = key;
            label.style.translate = key === "0px 0px" ? "" : key;
          }
        }
      }

      if (anyGone) syncPeerList();
      if (anyBusy) {
        rafRef.current = window.requestAnimationFrame(step);
      } else {
        lastFrameRef.current = 0;
        scheduleIdleCheck(() => wakeSpringRef.current());
      }
    };

    const wake = () => {
      if (rafRef.current || document.hidden || peersRef.current.size === 0) return;
      lastFrameRef.current = performance.now();
      rafRef.current = window.requestAnimationFrame(step);
    };
    wakeSpringRef.current = wake;

    return () => {
      window.cancelAnimationFrame(rafRef.current);
      rafRef.current = 0;
      window.clearTimeout(idleTimerRef.current);
    };
  }, [scheduleIdleCheck, syncPeerList]);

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
      if (!reduceMq.matches) return; // they come back with their next move
      peersRef.current.clear();
      domRefs.current.clear();
      syncPeerList();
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
        // snap on scroll so remote cursors stay glued to the page without rubber-banding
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
      // under reduced motion nobody's cursor is drawn: gliding is motion, and without the glide they hop.
      // the socket stays open, so this visitor still shows up for everyone else
      if (reducedRef.current) return;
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
        existing.leaving = false; // back before the fade finished: it comes up again from where it was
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
          sx: pt.x,
          sy: pt.y,
          inView: pt.inView,
          initialized: false,
          leaving: false,
          lastMoveAt: seenAt,
        });
        syncPeerList();
      }
      wakeSpringRef.current();
    };

    const removePeer = (id: string) => {
      const peer = peersRef.current.get(id);
      if (!peer) return;
      // fade out the way they faded in, unless nothing is drawn yet or no frames are running to fade with
      if (!document.hidden && peer.opacity >= GONE_OPACITY) {
        peer.leaving = true;
        wakeSpringRef.current();
        return;
      }
      peersRef.current.delete(id);
      domRefs.current.delete(id);
      syncPeerList();
      if (peersRef.current.size === 0) {
        window.cancelAnimationFrame(rafRef.current);
        rafRef.current = 0;
        window.clearTimeout(idleTimerRef.current);
      }
    };

    const spawnRipple = (id: string, z: ActiveZone, u: number, v: number) => {
      if (reducedRef.current || document.hidden) return;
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

          // everyone starts to leave; whoever is in the snapshot is still here and stays
          for (const pid of peersRef.current.keys()) removePeer(pid);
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
          if (reducedRef.current) return;
          // let the place itself answer: a tap on the wall stirs the leaves at that spot (dappled.tsx listens,
          // and cancels the event when it does); anywhere else, or with the leaves at rest, a ring
          const tap = new CustomEvent("visitor-tap", { cancelable: true, detail: { z: msg.z, u: msg.u, v: msg.v } });
          if (window.dispatchEvent(tap)) spawnRipple(msg.id, msg.z, msg.u, msg.v);
          return;
        }

        if (msg.t === "a" || msg.t === "l") {
          removePeer(msg.id);
        }
      });

      ws.addEventListener("close", () => {
        if (wsRef.current === ws) wsRef.current = null;
        if (dead) return;
        for (const pid of peersRef.current.keys()) removePeer(pid);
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

    // a scroll moves the page under a still pointer, so the next send must not be swallowed by the deadzone
    let forceNext = false;

    const flushMove = () => {
      flushTimer = 0;
      if (dead || onlineCountRef.current <= 1 || !lastLocalPtrRef.current.active) return;
      const { x, y } = lastLocalPtrRef.current;
      if (!forceNext && Math.hypot(x - lastSentX, y - lastSentY) < SEND_DEADZONE_PX) return;
      forceNext = false;
      lastSentAt = performance.now();
      lastSentX = x;
      lastSentY = y;
      sendPointerNow(x, y, "m");
    };

    // throttled send of the local pointer (~30 Hz), with a trailing flush so the last position always lands
    const queueMove = (force = false) => {
      if (force) forceNext = true;
      if (dead || onlineCountRef.current <= 1 || !lastLocalPtrRef.current.active) return;
      const elapsed = performance.now() - lastSentAt;
      if (elapsed < SEND_INTERVAL_MS) {
        if (!flushTimer) flushTimer = window.setTimeout(flushMove, SEND_INTERVAL_MS - elapsed);
        return;
      }
      window.clearTimeout(flushTimer);
      flushMove();
    };

    const sendClick = (x: number, y: number) => {
      lastLocalPtrRef.current = { x, y, active: true };
      if (onlineCountRef.current <= 1) return;
      window.clearTimeout(flushTimer);
      flushTimer = 0;
      forceNext = false;
      lastSentAt = performance.now();
      lastSentX = x;
      lastSentY = y;
      sendPointerNow(x, y, "k");
    };

    const onPointerMove = (e: PointerEvent) => {
      lastLocalPtrRef.current = { x: e.clientX, y: e.clientY, active: true };
      // wake the loop when the pointer crosses into or out of a cursor's hover radius
      if (peersRef.current.size > 0) {
        for (const peer of peersRef.current.values()) {
          const el = domRefs.current.get(peer.id);
          const near = Math.hypot(e.clientX - peer.sx, e.clientY - peer.sy) <= PROXIMITY_PX;
          if (near !== (el?.dataset.near === "1")) {
            wakeSpringRef.current();
            break;
          }
        }
      }
      queueMove();
    };

    const onPointerDown = (e: PointerEvent) => {
      if (e.pointerType === "touch") {
        // on a phone the finger is the cursor: it lands here, and a tap (not a scroll) gets the ripple on pointerup
        lastLocalPtrRef.current = { x: e.clientX, y: e.clientY, active: true };
        queueMove(true);
        return;
      }
      if (e.button !== 0) return;
      sendClick(e.clientX, e.clientY);
    };

    // touch pointerup only fires for taps; a swipe that scrolls ends in pointercancel instead
    const onPointerUp = (e: PointerEvent) => {
      if (e.pointerType === "touch") sendClick(e.clientX, e.clientY);
    };

    const onAway = () => {
      window.clearTimeout(flushTimer);
      flushTimer = 0;
      lastLocalPtrRef.current.active = false;
      sendJson({ t: "a" });
    };

    // a lifted finger also "leaves"; only a mouse or pen leaving the window means away
    const onPointerLeave = (e: PointerEvent) => {
      if (e.pointerType !== "touch") onAway();
    };

    // wheel, trackpad and a phone's momentum scroll move the page under a pointer that isn't moving
    const onScroll = () => {
      refreshRects();
      queueMove(true);
    };

    const onVisChange = () => {
      if (document.hidden) {
        onAway();
        window.cancelAnimationFrame(rafRef.current);
        rafRef.current = 0;
        // the loop stops here, so anyone caught mid-fade goes now instead of waiting half-faded
        for (const peer of peersRef.current.values()) if (peer.leaving) removePeer(peer.id);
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
    window.addEventListener("pointerup", onPointerUp, { passive: true });
    document.addEventListener("pointerleave", onPointerLeave, { passive: true });
    window.addEventListener("scroll", onScroll, { passive: true });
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
      window.removeEventListener("pointerup", onPointerUp);
      document.removeEventListener("pointerleave", onPointerLeave);
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", refreshRects);
      document.removeEventListener("visibilitychange", onVisChange);
      window.removeEventListener("online", onOnline);
      wsRef.current?.close(1000, "unmount");
      wsRef.current = null;
    };
  }, [syncPeerList]);

  if ((peerList.length === 0 && ripples.length === 0) || typeof document === "undefined") return null;

  return createPortal(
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
            {/* the macOS arrow in this visitor's colour, white rim, soft shadow; its tip sits exactly on the point */}
            <div className="origin-top-left transition-transform duration-200 ease-[cubic-bezier(0.22,1,0.36,1)]">
              <svg
                width="18"
                height="24.75"
                viewBox="-2 -2 16 22"
                fill="none"
                className="block -translate-x-[2.25px] -translate-y-[2.25px] drop-shadow-[0_1px_1.5px_rgb(0_0_0/0.45)]"
              >
                <path
                  d="M0 0V16L4.2 12.1 6.6 17.9 8.9 16.9 6.6 11.4H11.4Z"
                  fill={color}
                  stroke="#fff"
                  strokeWidth="2.4"
                  strokeLinejoin="round"
                  paintOrder="stroke"
                />
              </svg>
            </div>
            {/* just their flag, floating by the arrow while your own cursor is near it */}
            <span
              style={{ color }}
              className="absolute left-[14px] top-[13px] origin-top-left scale-75 whitespace-nowrap text-[15px] leading-none opacity-0 drop-shadow-[0_1px_2px_rgb(0_0_0/0.3)] transition-[opacity,scale] duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] group-data-[near=1]:scale-100 group-data-[near=1]:opacity-100"
            >
              {flag || <GlobeGlyph size={13} />}
            </span>
          </div>
        );
      })}
    </div>,
    document.body,
  );
}
