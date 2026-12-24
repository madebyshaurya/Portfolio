"use client";

import Link from "next/link";
import { useRef, useState } from "react";
import type { Post } from "@/content/writing/types";

export type Row = Pick<Post, "slug" | "title" | "summary" | "readingTime"> & { year: string; showYear: boolean };

/**
 * The list of posts, with one plate that slides from row to row under the
 * pointer (or keyboard focus). The other rows dim while one is pointed at. On
 * touch it's a plain list.
 */
export function PostRows({ rows, years = true }: { rows: Row[]; years?: boolean }) {
  const list = useRef<HTMLUListElement>(null);
  const [plate, setPlate] = useState({ on: false, slide: false, top: 0, height: 0 });

  // it slides only from a row it's already on; arriving at the list, it fades in where it is
  function moveTo(row: HTMLElement) {
    const { offsetTop: top, offsetHeight: height } = row;
    setPlate((was) => ({ on: true, slide: was.on, top, height }));
  }

  function leave() {
    setPlate((was) => ({ ...was, on: false }));
  }

  return (
    <ul
      ref={list}
      className="group/list relative -mx-3"
      onPointerLeave={(e) => { if (e.pointerType === "mouse") leave(); }}
      onBlur={(e) => { if (!list.current?.contains(e.relatedTarget as Node)) leave(); }}
    >
      {/* only its place and opacity are animated, never its height (reduced motion: globals.css stills both) */}
      <li
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-0 top-0 hidden rounded-xl bg-zinc-50 shadow-[inset_0_0_0_1px_rgba(0,0,0,0.04),inset_0_1px_0_#fff,0_1px_2px_rgba(0,0,0,0.03)] pointer-fine:block"
        style={{
          height: plate.height,
          opacity: plate.on ? 1 : 0,
          transform: `translateY(${plate.top}px)`,
          transition: `opacity 150ms ease${plate.slide ? ", transform 260ms cubic-bezier(0.22, 1, 0.36, 1)" : ""}`,
        }}
      />
      {rows.map((p) => (
        <li key={p.slug} className="relative transition-opacity duration-200 pointer-fine:group-hover/list:opacity-50 pointer-fine:hover:opacity-100!">
          <Link
            href={`/writing/${p.slug}`}
            className={`grid items-baseline gap-x-4 rounded-xl px-3 py-3.5 outline-none focus-visible:ring-2 focus-visible:ring-zinc-900 active:bg-zinc-50 pointer-fine:active:bg-transparent ${years ? "grid-cols-[2.75rem_1fr_auto] sm:grid-cols-[3.25rem_1fr_auto]" : "grid-cols-[1fr_auto]"}`}
            onPointerEnter={(e) => { if (e.pointerType === "mouse") moveTo(e.currentTarget.parentElement!); }}
            onFocus={(e) => moveTo(e.currentTarget.parentElement!)}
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
