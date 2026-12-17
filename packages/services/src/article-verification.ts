import { type DefaultTreeAdapterTypes, parseFragment } from "parse5";

type Node = DefaultTreeAdapterTypes.ChildNode;
const whitespace = /[\t\r\n ]+/g;
const block = /^(p|h[1-6]|li|blockquote|figcaption)$/;
const normalized = (text: string, trim: boolean) =>
  (trim ? text.trim() : text).replace(whitespace, " ");

// Compare only as deep as the authored tree. Ignore provider-generated IDs
// and indentation, but preserve inline spacing, destinations and code bytes.
function sameNode(
  expected: Node,
  actual: Node,
  pre: boolean,
  trim: boolean
): boolean {
  if ("value" in expected) {
    if (!("value" in actual)) {
      return false;
    }
    return pre
      ? expected.value === actual.value
      : normalized(expected.value, trim) === normalized(actual.value, trim);
  }
  if (
    !("tagName" in expected && "tagName" in actual) ||
    expected.tagName !== actual.tagName ||
    expected.namespaceURI !== actual.namespaceURI
  ) {
    return false;
  }
  const attrs = actual.attrs.filter((a) => a.name !== "id");
  if (
    attrs.length !== expected.attrs.length ||
    !expected.attrs.every((a) =>
      attrs.some(
        (b) =>
          a.name === b.name &&
          a.value === b.value &&
          a.namespace === b.namespace
      )
    )
  ) {
    return false;
  }
  const children = expected.childNodes;
  return (
    children.length === actual.childNodes.length &&
    children.every((child, index) =>
      sameNode(
        child,
        actual.childNodes[index]!,
        pre || expected.tagName === "pre",
        children.length === 1 && block.test(expected.tagName)
      )
    )
  );
}

export function matchesArticleHtml(expected: string, actual: unknown): boolean {
  if (typeof actual !== "string") {
    return false;
  }
  if (actual === expected) {
    return true;
  }
  const blocks = (value: string) =>
    parseFragment(value).childNodes.filter(
      (node) => !("value" in node) || node.value.trim() !== ""
    );
  const wanted = blocks(expected);
  const reported = blocks(actual);
  return (
    wanted.length === reported.length &&
    wanted.every((node, i) => sameNode(node, reported[i]!, false, false))
  );
}
