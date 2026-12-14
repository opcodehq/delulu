export type Cell = string | number | boolean | null | undefined;
const formula = /^(?:[\t\r\n]|[\s\uFEFF]*[=+@\-＝＋＠－])/u;
const needsQuotes = /[",\r\n]/;
function encode(value: Cell): string {
  if (value == null) {
    return "";
  }
  if (typeof value !== "string") {
    return String(value);
  }
  // Provider text, including captions, can start with a spreadsheet formula.
  const text = formula.test(value) ? "'" + value : value;
  return needsQuotes.test(text) ? '"' + text.replaceAll('"', '""') + '"' : text;
}
export function csvLine(values: readonly Cell[]) {
  return values.map(encode).join(",");
}
