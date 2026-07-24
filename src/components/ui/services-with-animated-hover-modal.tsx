"use client"

import gsap from "gsap"
import { motion } from "motion/react"
import { ArrowUpRight } from "lucide-react"
import Image from "next/image"
import { useEffect, useRef, useState } from "react"
import { useStars } from "@/hooks/use-stars"
import { SPRING, DURATION, EASE_OUT } from "@/lib/motion"

interface ProjectItem {
  image: string
  title: string
  description: string
  tag?: string
  badge?: "yc-s26"
  liveStars?: boolean
  href: string
}

const projects: ProjectItem[] = [
  {
    image: "/projects/trident.png",
    title: "Trident",
    description: "autonomous cybersecurity agents",
    badge: "yc-s26",
    href: "https://tridentsecurity.io",
  },
  {
    image: "/projects/spendsmart.png",
    title: "SpendSmart",
    description: "open-source ios expense tracker — 1.5m+ views on twitter",
    tag: "549 ★",
    liveStars: true,
    href: "https://github.com/madebyshaurya/SpendSmart",
  },
  {
    image: "/projects/fizzix.png",
    title: "Fizzix",
    description: "interactive physics playgrounds — won me a trip to apple park",
    tag: "SSC '24",
    href: "https://github.com/madebyshaurya/Fizzix",
  },
  {
    image: "/projects/aceit.jpeg",
    title: "Ace It",
    description: "ai study flashcards — $5k buildspace grant",
    tag: "Buildspace S5",
    href: "#",
  },
]

function YCBadge() {
  return (
    <span className="inline-flex shrink-0 items-center gap-1 rounded-full border border-zinc-200 bg-zinc-50 py-0.5 pl-1 pr-2 text-[11px] font-medium leading-none text-zinc-500">
      <span className="flex h-3.5 w-3.5 items-center justify-center rounded-[3px] bg-[#ff6600] text-[9px] font-bold leading-none text-white">
        Y
      </span>
      S26
    </span>
  )
}

const modalAnimation = {
  closed: {
    scale: 0.96,
    opacity: 0,
    transition: { duration: DURATION.fast, ease: EASE_OUT },
  },
  enter: {
    scale: 1,
    opacity: 1,
    transition: SPRING,
  },
  initial: { scale: 0.96, opacity: 0 },
}

export function ProjectsHoverModal() {
  const [modal, setModal] = useState({ active: false, index: 0 })
  const containerRef = useRef<HTMLDivElement>(null)
  const [isMobile, setIsMobile] = useState(false)
  const stars = useStars()

  useEffect(() => {
    const check = () => setIsMobile(window.innerWidth < 768)
    check()
    window.addEventListener("resize", check)
    return () => window.removeEventListener("resize", check)
  }, [])

  const tagFor = (project: ProjectItem) =>
    project.liveStars ? `${stars.toLocaleString()} ★` : project.tag ?? ""

  return (
    <section className="relative w-full">
      <h2 className="text-xs text-zinc-400 tracking-wide uppercase mb-5">
        Selected Work
      </h2>
      <div ref={containerRef} className="relative">
        <div className="flex w-full flex-col">
          {projects.map((project, index) => (
            <a
              key={project.title}
              href={project.href}
              target="_blank"
              rel="noopener noreferrer"
              className="group block border-t border-zinc-100 py-5 last:border-b"
              onMouseEnter={() => !isMobile && setModal({ active: true, index })}
              onMouseLeave={() => !isMobile && setModal({ active: false, index })}
            >
              <div className="flex items-start justify-between gap-4">
                <div className="min-w-0">
                  <h3
                    className="text-[26px] sm:text-[32px] font-normal tracking-tight leading-[1.15] text-zinc-900"
                    style={{ fontFamily: "var(--font-editorial)" }}
                  >
                    {project.title}
                    {project.badge === "yc-s26" ? (
                      <span className="ml-2.5 inline-block align-middle font-sans text-base">
                        <YCBadge />
                      </span>
                    ) : project.tag || project.liveStars ? (
                      <sup className="ml-1.5 font-mono text-[0.4em] font-normal tabular-nums text-zinc-400">
                        {tagFor(project)}
                      </sup>
                    ) : null}
                  </h3>
                  <p className="mt-1 text-sm text-zinc-400 transition-colors duration-300 group-hover:text-zinc-500">
                    {project.description}
                  </p>
                </div>
                <ArrowUpRight className="mt-1.5 h-4 w-4 shrink-0 -translate-x-1 text-zinc-300 opacity-0 transition-all duration-300 ease-out group-hover:translate-x-0 group-hover:opacity-100" />
              </div>
            </a>
          ))}
        </div>
        {!isMobile && (
          <FollowModal modal={modal} projects={projects} containerRef={containerRef} />
        )}
      </div>
    </section>
  )
}

function FollowModal({
  modal,
  projects,
  containerRef,
}: {
  modal: { active: boolean; index: number }
  projects: ProjectItem[]
  containerRef: React.RefObject<HTMLDivElement | null>
}) {
  const { active, index } = modal
  const modalRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!modalRef.current || !containerRef.current) return

    const xMove = gsap.quickTo(modalRef.current, "left", {
      duration: 0.5,
      ease: "power3",
    })
    const yMove = gsap.quickTo(modalRef.current, "top", {
      duration: 0.5,
      ease: "power3",
    })

    const handleMouseMove = (e: MouseEvent) => {
      if (!containerRef.current) return
      const rect = containerRef.current.getBoundingClientRect()
      xMove(e.clientX - rect.left + 16)
      yMove(e.clientY - rect.top - 80)
    }

    window.addEventListener("mousemove", handleMouseMove)
    return () => window.removeEventListener("mousemove", handleMouseMove)
  }, [containerRef])

  return (
    <motion.div
      animate={active ? "enter" : "closed"}
      className="pointer-events-none absolute z-50 overflow-hidden rounded-lg shadow-[0_2px_8px_rgba(0,0,0,0.05),0_1px_2px_rgba(0,0,0,0.03)]"
      initial="initial"
      ref={modalRef}
      variants={modalAnimation}
      style={{ width: 240, height: 150 }}
    >
      <div
        className="absolute h-full w-full transition-[top] duration-400 ease-[cubic-bezier(0.76,0,0.24,1)]"
        style={{ top: `${index * -100}%` }}
      >
        {projects.map((project) => (
          <div className="relative h-full w-full" key={project.title}>
            <Image
              alt={project.title}
              className="object-cover"
              fill
              src={project.image}
              sizes="240px"
            />
          </div>
        ))}
      </div>
    </motion.div>
  )
}
