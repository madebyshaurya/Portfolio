import type { ReactNode } from "react";
import s from "./prose.module.css";

// A small highlighter for the languages the posts use (TypeScript, C, GLSL,
// JSON, shell). One regex pass on the server, no client code. The palette is
// the riso look's two inks: orange strings, blue numbers, zinc for the rest.

const KEYWORDS = new Set(
  (
    "const let var function return if else for while do switch case break continue new class extends import from " +
    "export default type interface as async await of in typeof static void true false null undefined this " +
    "bool char int float double uint8_t uint16_t uint32_t struct enum sizeof uniform varying attribute vec2 vec3 vec4 " +
    "mat3 mat4 sampler2D precision highp mediump"
  ).split(" "),
);

const TOKEN =
  /(\/\/[^\n]*|\/\*[\s\S]*?\*\/)|("(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|`(?:[^`\\]|\\.)*`)|(#\s*(?:include|define|ifdef|ifndef|endif|if|else|pragma)\b)|(\b(?:0x[\da-fA-F]+|\d+(?:\.\d+)?(?:e[+-]?\d+)?)[fFuUlL]*\b|\.\d+\b)|([A-Za-z_$][\w$]*)(?=\s*\()|([A-Za-z_$][\w$]*)|([{}()[\];,.])/g;

export function highlight(code: string): ReactNode[] {
  const out: ReactNode[] = [];
  let last = 0, k = 0;
  for (const m of code.matchAll(TOKEN)) {
    const i = m.index ?? 0;
    if (i > last) out.push(code.slice(last, i));
    const [text, comment, str, pre, num, fn, word, punct] = m;
    const cls = comment ? s.tkC
      : str ? s.tkS
      : pre ? s.tkK
      : num ? s.tkN
      : fn ? (KEYWORDS.has(fn) ? s.tkK : s.tkF)
      : word ? (KEYWORDS.has(word) ? s.tkK : null)
      : punct ? s.tkP
      : null;
    out.push(cls ? <span key={k++} className={cls}>{text}</span> : text);
    last = i + text.length;
  }
  if (last < code.length) out.push(code.slice(last));
  return out;
}

const NAMES: Record<string, string> = { ts: "typescript", tsx: "tsx", js: "javascript", c: "c", glsl: "glsl", json: "json", sh: "shell", bash: "shell" };

/** a fenced block: a card with the file name (or the language) on top */
export function CodeBlock({ code, lang, title }: { code: string; lang?: string; title?: string }) {
  const body = code.replace(/\n$/, "");
  const plain = !lang || lang === "text" || lang === "txt";
  return (
    <figure data-block="" className={s.block}>
      <figcaption className={s.blockHead}>
        <span>{title ?? NAMES[lang ?? ""] ?? lang ?? "code"}</span>
        {title && !plain ? <span>{NAMES[lang] ?? lang}</span> : null}
      </figcaption>
      <pre className={s.pre}>
        <code>{plain ? body : highlight(body)}</code>
      </pre>
    </figure>
  );
}
