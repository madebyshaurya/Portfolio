"use client";

import Link from "next/link";
import { motion, useReducedMotion, useSpring, useTransform } from "motion/react";
import { useRef, useState } from "react";
import type { Post } from "@/content/writing/types";

export type Row = Pick<Post, "slug" | "title" | "summary" | "readingTime"> & { year: string; showYear: boolean };

/**
 * The list of posts, with one plate that springs from row to row under the
 * pointer (or keyboard focus) and leans a few pixels toward it. The other rows
 * dim while one is pointed at. On touch it's a plain list.
 */
export function PostRows({ rows, years = true }: { rows: Row[]; years?: boolean }) {
  const list = useRef<HTMLUListElement>(null);
  const reduce = useReducedMotion() ?? false;
  const [on, setOn] = useState(false);
  const spring = { stiffness: 320, damping: 30, mass: 0.7 };
  const y = useSpring(0, spring), h = useSpring(0, spring);
  const mx = useSpring(0, { stiffness: 195, damping: 23.5 }), my = useSpring(0, { stiffness: 195, damping: 23.5 });
  const plateY = useTransform(() => y.get() + my.get());

  function moveTo(el: HTMLElement, first: boolean) {
    const top = el.offsetTop, height = el.offsetHeight;
    if (first || reduce) { y.jump(top); h.jump(height); }
    else { y.set(top); h.set(height); }
    setOn(true);
  }

  function lean(e: React.PointerEvent<HTMLElement>) {
    if (reduce || e.pointerType !== "mouse") return;
    const r = e.currentTarget.getBoundingClientRect();
    const nx = Math.max(-1, Math.min(1, (e.clientX - (r.left + r.width / 2)) / (r.width / 2)));
    const ny = Math.max(-1, Math.min(1, (e.clientY - (r.top + r.height / 2)) / (r.height / 2)));
    mx.set(nx * 6);
    my.set(ny * 3);
  }

  function leave() {
    setOn(false);
    mx.set(0);
    my.set(0);
  }

  return (
    <ul
      ref={list}
      className="group/list relative -mx-3"
      onPointerLeave={(e) => { if (e.pointerType === "mouse") leave(); }}
      onBlur={(e) => { if (!list.current?.contains(e.relatedTarget as Node)) leave(); }}
    >
      <motion.li
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-0 top-0 hidden rounded-xl bg-zinc-50 shadow-[inset_0_0_0_1px_rgba(0,0,0,0.04),inset_0_1px_0_#fff,0_1px_2px_rgba(0,0,0,0.03)] pointer-fine:block"
        style={{ y: plateY, height: h, x: mx }}
        initial={false}
        animate={{ opacity: on ? 1 : 0 }}
        transition={{ duration: on ? 0.12 : 0.2 }}
      />
      {rows.map((p) => (
        <li key={p.slug} className="relative transition-opacity duration-200 pointer-fine:group-hover/list:opacity-50 pointer-fine:hover:opacity-100!">
          <Link
            href={`/writing/${p.slug}`}
            className={`grid items-baseline gap-x-4 rounded-xl px-3 py-3.5 outline-none focus-visible:ring-2 focus-visible:ring-zinc-900 active:bg-zinc-50 pointer-fine:active:bg-transparent ${years ? "grid-cols-[2.75rem_1fr_auto] sm:grid-cols-[3.25rem_1fr_auto]" : "grid-cols-[1fr_auto]"}`}
            onPointerEnter={(e) => { if (e.pointerType === "mouse") moveTo(e.currentTarget.parentElement!, !on); }}
            onPointerMove={lean}
            onFocus={(e) => moveTo(e.currentTarget.parentElement!, !on)}
          >
            {years ? (
              <span className="font-mono text-[12px] tabular-nums text-zinc-400" aria-hidden={!p.showYear}>
                {p.showYear ? p.year : ""}
              </span>
            ) : null}
            <span className="min-w-0">
              <span className="block text-[15px] font-medium leading-snug tracking-[-0.01em] text-zinc-900">{p.title}</span>
              <span className="mt-1 block text-[13.5px] leading-relaxed text-zinc-500">{p.summary}</span>
            </span>
            <span className="whitespace-nowrap font-mono text-[11.5px] tabular-nums text-zinc-400">{p.readingTime} min</span>
          </Link>
        </li>
      ))}
    </ul>
  );
}
