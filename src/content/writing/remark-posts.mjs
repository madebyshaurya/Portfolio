// The posts' one remark plugin. It does two small jobs:
//
// 1. Counts the words a reader will actually read and adds
//    `export const readingTime = <minutes>` to every post, so the index can
//    show it without loading the post. Prose counts in full, captions too, and
//    code at a third, since nobody reads a code block word by word.
// 2. Passes a fence's title through to the code block:
//    ```c title="keymap.c"  becomes  <code data-title="keymap.c">.

const WPM = 230;

/** @param {string} s */
const count = (s) => (s.match(/[\p{L}\p{N}][\p{L}\p{N}'’.-]*/gu) ?? []).length;

/** @param {any} node */
function words(node) {
  switch (node.type) {
    case "text":
    case "inlineCode":
      return count(node.value);
    case "code":
      return count(node.value) / 3;
    case "mdxjsEsm":
    case "mdxFlowExpression":
    case "mdxTextExpression":
      return 0;
  }
  let n = 0;
  if (node.type === "mdxJsxFlowElement" || node.type === "mdxJsxTextElement") {
    for (const a of node.attributes ?? []) {
      if (a.type === "mdxJsxAttribute" && a.name === "caption" && typeof a.value === "string") n += count(a.value);
    }
  }
  for (const child of node.children ?? []) n += words(child);
  return n;
}

/** @param {any} node */
function titles(node) {
  if (node.type === "code" && node.meta) {
    const m = /title="([^"]+)"/.exec(node.meta);
    if (m) node.data = { ...node.data, hProperties: { ...node.data?.hProperties, "data-title": m[1] } };
  }
  for (const child of node.children ?? []) titles(child);
}

export default function remarkPosts() {
  /** @param {any} tree */
  return (tree) => {
    titles(tree);
    const minutes = Math.max(1, Math.round(words(tree) / WPM));
    tree.children.push({
      type: "mdxjsEsm",
      value: `export const readingTime = ${minutes}`,
      data: {
        estree: {
          type: "Program",
          sourceType: "module",
          body: [
            {
              type: "ExportNamedDeclaration",
              specifiers: [],
              source: null,
              declaration: {
                type: "VariableDeclaration",
                kind: "const",
                declarations: [
                  {
                    type: "VariableDeclarator",
                    id: { type: "Identifier", name: "readingTime" },
                    init: { type: "Literal", value: minutes, raw: String(minutes) },
                  },
                ],
              },
            },
          ],
        },
      },
    });
  };
}
