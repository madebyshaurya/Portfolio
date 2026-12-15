// lets Node import the site's TypeScript modules: "./geo" -> "./geo.ts", compiled with the site's own
// typescript package (city.ts uses syntax that Node's type stripping does not take)
import { createRequire, registerHooks } from "node:module";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
const ts = createRequire(new URL("../../../package.json", import.meta.url))("typescript");
registerHooks({
  resolve(spec, ctx, next) {
    if ((spec.startsWith("./") || spec.startsWith("../")) && !/\.[cm]?[jt]s$|\.json$/.test(spec)) {
      try {
        return next(spec + ".ts", ctx);
      } catch {
        /* not a .ts sibling */
      }
    }
    return next(spec, ctx);
  },
  load(url, ctx, next) {
    if (url.startsWith("file:") && url.endsWith(".ts")) {
      const src = readFileSync(fileURLToPath(url), "utf8");
      const js = ts.transpileModule(src, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText;
      return { format: "module", source: js, shortCircuit: true };
    }
    return next(url, ctx);
  },
});
