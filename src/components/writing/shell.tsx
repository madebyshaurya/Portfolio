import Link from "next/link";
import type { ReactNode } from "react";
import { Footer } from "@/components/footer";
import { writingFaces } from "./fonts";

/**
 * The writing pages' frame: the homepage's white card on stone, the same
 * sticky footer revealed underneath, and a small path back home on top.
 */
export function WritingShell({ children, here }: { children: ReactNode; here?: { href: string; label: string } }) {
  return (
    <div className={`${writingFaces} bg-stone-100`}>
      <div className="relative z-10 p-3 sm:p-6">
        <div className="min-h-[calc(100svh-1.5rem)] w-full rounded-2xl bg-white px-6 pb-20 pt-6 shadow-[0_1px_3px_rgba(0,0,0,0.04),0_0_0_1px_rgba(0,0,0,0.02)] sm:min-h-[calc(100svh-3rem)] sm:rounded-3xl sm:px-10 sm:pb-28 sm:pt-8">
          <nav aria-label="Breadcrumb" className="flex items-center gap-1.5 text-[13px] text-zinc-400">
            <Link href="/" className="rounded-sm font-medium text-zinc-900 transition-colors duration-200 hover:text-zinc-500 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-zinc-900">
              Shaurya Gupta
            </Link>
            <span aria-hidden="true" className="text-zinc-300">/</span>
            {here ? (
              <Link href={here.href} className="rounded-sm transition-colors duration-200 hover:text-zinc-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-zinc-900">
                {here.label}
              </Link>
            ) : (
              <span className="text-zinc-500" aria-current="page">writing</span>
            )}
          </nav>
          {children}
        </div>
      </div>
      <Footer />
    </div>
  );
}
