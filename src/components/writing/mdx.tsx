import Image, { type StaticImageData } from "next/image";
import Link from "next/link";
import { Children, isValidElement, type ComponentProps, type ReactElement, type ReactNode } from "react";
import type { MDXComponents } from "mdx/types";
import { CodeBlock } from "./code";
import s from "./prose.module.css";

// The pieces a post is made of. Plain markdown maps onto the first group;
// the rest are for writing JSX in a post: <Figure>, <Sidenote>, <Callout>…

const textOf = (node: ReactNode): string =>
  typeof node === "string" || typeof node === "number" ? String(node)
  : Array.isArray(node) ? node.map(textOf).join("")
  : isValidElement<{ children?: ReactNode }>(node) ? textOf(node.props.children)
  : "";

const slugify = (text: string) =>
  text.toLowerCase().replace(/[’'"]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

function heading(Tag: "h2" | "h3") {
  return function Heading({ children }: { children?: ReactNode }) {
    const id = slugify(textOf(children));
    return (
      <Tag id={id} className={Tag === "h2" ? s.h2 : s.h3}>
        <a href={`#${id}`} className={s.anchor}>{children}</a>
      </Tag>
    );
  };
}

function A({ href = "", children, ...rest }: ComponentProps<"a">) {
  if (href.startsWith("/") || href.startsWith("#")) {
    return <Link href={href} className={s.link} {...rest}>{children}</Link>;
  }
  return <a href={href} className={s.link} target="_blank" rel="noopener noreferrer" {...rest}>{children}</a>;
}

/** fenced code arrives as <pre><code class="language-x">…</code></pre> */
function Pre({ children }: { children?: ReactNode }) {
  const code = Children.only(children) as ReactElement<{ className?: string; children?: ReactNode; "data-title"?: string }>;
  const lang = /language-(\w+)/.exec(code.props.className ?? "")?.[1];
  return <CodeBlock code={textOf(code.props.children)} lang={lang} title={code.props["data-title"]} />;
}

// ---- for writing in JSX -------------------------------------------------------------------

/** an image (a static import, so it is sized and blurred up) with a caption under it */
export function Figure({ src, alt, caption, wide = false, narrow = false }: { src: StaticImageData; alt: string; caption?: ReactNode; wide?: boolean; narrow?: boolean }) {
  return (
    <figure data-block="" data-wide={wide ? "" : undefined} className={`${s.figure} ${narrow ? s.narrow : ""}`}>
      <div className={s.frame}>
        <Image src={src} alt={alt} placeholder="blur" sizes="(min-width: 768px) 720px, 100vw" />
      </div>
      {caption ? <figcaption className={s.caption}>{caption}</figcaption> : null}
    </figure>
  );
}

/**
 * A note on the side. Put it straight after the word it belongs to, inside the
 * sentence: on a wide screen it sits in the margin, on a phone the number
 * opens it under the line.
 */
export function Sidenote({ children }: { children: ReactNode }) {
  return (
    <span className={s.sn}>
      <label className={s.snRef}>
        <input type="checkbox" className={s.snToggle} aria-label="Show the note" />
        <span className={s.snNum} aria-hidden="true" />
      </label>
      <span className={s.snNote} role="note">{children}</span>
    </span>
  );
}

/** a live component from elsewhere on the site, dropped into the post as it is */
export function Embed({ children, caption, wide = true }: { children: ReactNode; caption?: ReactNode; wide?: boolean }) {
  return (
    <figure data-block="" data-wide={wide ? "" : undefined} className={s.embed}>
      {children}
      {caption ? <figcaption className={s.caption}>{caption}</figcaption> : null}
    </figure>
  );
}

export function Callout({ label = "note", children }: { label?: string; children: ReactNode }) {
  return (
    <aside data-block="" className={s.callout}>
      <span className={s.calloutLabel}>{label}</span>
      {children}
    </aside>
  );
}

/** a line worth pulling out; the serif at its display size, once a post at most */
export function PullQuote({ children, cite }: { children: ReactNode; cite?: string }) {
  return (
    <blockquote className={s.pull}>
      {children}
      {cite ? <cite>{cite}</cite> : null}
    </blockquote>
  );
}

export const Kbd = ({ children }: { children: ReactNode }) => <kbd className={s.kbd}>{children}</kbd>;

/** small capitals, for acronyms in running text: <Sc>oled</Sc> */
export const Sc = ({ children }: { children: ReactNode }) => <span className={s.sc}>{children}</span>;

/** a spec sheet: <Specs><Spec k="mcu">…</Spec></Specs> */
export const Specs = ({ children }: { children: ReactNode }) => <dl data-block="" className={s.specs}>{children}</dl>;
export const Spec = ({ k, children }: { k: string; children: ReactNode }) => (
  <div>
    <dt>{k}</dt>
    <dd>{children}</dd>
  </div>
);

export const components: MDXComponents = {
  h1: heading("h2"),
  h2: heading("h2"),
  h3: heading("h3"),
  a: A,
  pre: Pre,
  code: (props) => <code className={s.code} {...props} />,
  ul: (props) => <ul className={s.ul} {...props} />,
  ol: (props) => <ol className={s.ol} {...props} />,
  blockquote: (props) => <blockquote className={s.quote} {...props} />,
  hr: () => <hr className={s.hr} />,
  Figure,
  Embed,
  Sidenote,
  Callout,
  PullQuote,
  Kbd,
  Sc,
  Specs,
  Spec,
};
