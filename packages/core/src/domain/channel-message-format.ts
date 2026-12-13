/**
 * The channel-message markdown dialect, parsed once into plain text plus
 * explicit formatting spans. Providers render spans in their own wire format
 * (Telegram entities today), so no provider receives raw markdown and no
 * provider-specific escaping rules leak into authored content.
 *
 * Supported syntax: `**bold**`, `*italic*`, `_italic_`, `~~strikethrough~~`,
 * `` `code` ``, fenced ```` ```lang ```` blocks and `[label](https://url)`.
 * A backslash escapes the next punctuation character. Unmatched delimiters
 * stay literal text. Offsets and lengths are UTF-16 code units.
 */
export type ChannelFormatSpan =
  | {
      readonly type: "bold" | "italic" | "strikethrough" | "code";
      readonly offset: number;
      readonly length: number;
    }
  | {
      readonly type: "pre";
      readonly offset: number;
      readonly length: number;
      readonly language?: string;
    }
  | {
      readonly type: "link";
      readonly offset: number;
      readonly length: number;
      readonly url: string;
    };

export interface FormattedChannelText {
  readonly text: string;
  readonly spans: readonly ChannelFormatSpan[];
}

const escapable = /[\\`*_~[\]()]/;
const wordCharacter = /[\p{L}\p{N}]/u;
const languagePattern = /^[A-Za-z0-9_+-]{1,32}$/;
const fence = "```";

const isUrl = (value: string): boolean => {
  try {
    const url = new URL(value);
    return (
      (url.protocol === "https:" || url.protocol === "http:") &&
      !url.username &&
      !url.password
    );
  } catch {
    return false;
  }
};

// Pair labels in one pass, including nested labels and escaped punctuation.
function indexLabels(input: string) {
  const stack: number[] = [];
  const labels = new Map<number, number>();
  const urlEnds = new Map<number, number>();
  let nextEnd = input.length;
  for (let i = 0; i < input.length; i++) {
    if (input[i] === "\\") {
      i++;
    } else if (input[i] === "[") {
      stack.push(i);
    } else if (input[i] === "]") {
      const open = stack.pop();
      if (open !== undefined) {
        labels.set(open, i);
      }
    }
  }
  for (let i = input.length - 1; i >= 0; i--) {
    if (input[i] === ")") {
      nextEnd = i;
    }
    if (input[i] === "(" && input[i - 1] === "]") {
      urlEnds.set(i - 1, nextEnd);
    }
  }
  return { labels, urlEnds };
}

// A delimiter may have thousands of openers but no closer. Reuse the
// suffix result inside each parsing scope, where code and escapes can
// change which closing markers are reachable.
function closingMarkers(input: string, start: number, end: number) {
  const cache = new Map<string, Int32Array>();
  return (from: number, delimiter: string, boundary: boolean) => {
    let closes = cache.get(delimiter);
    if (!closes) {
      closes = new Int32Array(end - start + 2).fill(-1);
      let tick = end;
      for (let i = end - 1; i >= start; i--) {
        const offset = i - start;
        const char = input[i];
        if (char === "\\") {
          closes[offset] = closes[offset + 2]!;
        } else if (char === "`") {
          closes[offset] = closes[(tick === end ? i : tick) + 1 - start]!;
          tick = i;
        } else if (
          input.startsWith(delimiter, i) &&
          i + delimiter.length <= end &&
          input[i - 1] !== " " &&
          !(boundary && wordCharacter.test(input[i + delimiter.length] ?? ""))
        ) {
          closes[offset] = i;
        } else {
          closes[offset] = closes[offset + 1]!;
        }
      }
      cache.set(delimiter, closes);
    }
    const offset = from - start;
    return closes[offset] === from
      ? closes[offset + 1]!
      : (closes[offset] ?? -1);
  };
}

const emphasis = [
  ["**", "bold", false],
  ["~~", "strikethrough", false],
  ["*", "italic", false],
  ["_", "italic", true],
] as const;

export const parseChannelMarkdown = (input: string): FormattedChannelText => {
  let text = "";
  const spans: ChannelFormatSpan[] = [];
  const links = input.includes("[") ? indexLabels(input) : undefined;
  const parse = (start: number, end: number, inLink: boolean) => {
    const findClose = closingMarkers(input, start, end);
    let index = start;
    while (index < end) {
      const char = input[index]!;
      const next = input[index + 1];
      if (char === "\\" && next !== undefined && escapable.test(next)) {
        text += next;
        index += 2;
        continue;
      }
      if (input.startsWith(fence, index)) {
        const close = input.indexOf(fence, index + fence.length);
        if (close !== -1 && close + fence.length <= end) {
          let body = input.slice(index + fence.length, close);
          const newline = body.indexOf("\n");
          const firstLine = newline === -1 ? "" : body.slice(0, newline);
          const language = languagePattern.test(firstLine)
            ? firstLine
            : undefined;
          if (newline !== -1 && (language || firstLine === "")) {
            body = body.slice(newline + 1);
          }
          if (body.endsWith("\n")) {
            body = body.slice(0, -1);
          }
          if (body.length > 0) {
            spans.push({
              type: "pre",
              offset: text.length,
              length: body.length,
              ...(language ? { language } : {}),
            });
            text += body;
            index = close + fence.length;
            continue;
          }
        }
      }
      if (char === "`") {
        const close = input.indexOf("`", index + 1);
        if (close !== -1 && close < end && close > index + 1) {
          const body = input.slice(index + 1, close);
          spans.push({
            type: "code",
            offset: text.length,
            length: body.length,
          });
          text += body;
          index = close + 1;
          continue;
        }
      }
      if (char === "[" && !inLink) {
        const labelEnd = links?.labels.get(index) ?? -1;
        if (
          labelEnd > index + 1 &&
          labelEnd < end &&
          input[labelEnd + 1] === "("
        ) {
          const urlEnd = links?.urlEnds.get(labelEnd) ?? end;
          const url = urlEnd < end ? input.slice(labelEnd + 2, urlEnd) : "";
          if (url && isUrl(url)) {
            const offset = text.length;
            parse(index + 1, labelEnd, true);
            if (text.length > offset) {
              spans.push({
                type: "link",
                offset,
                length: text.length - offset,
                url,
              });
            }
            index = urlEnd + 1;
            continue;
          }
        }
      }
      const marker = emphasis.find(
        ([delimiter, , boundary]) =>
          input.startsWith(delimiter, index) &&
          !(boundary && wordCharacter.test(input[index - 1] ?? "")) &&
          (input[index + delimiter.length] ?? " ") !== " "
      );
      if (marker) {
        const [delimiter, type, boundary] = marker;
        const close = findClose(index + delimiter.length, delimiter, boundary);
        if (close !== -1) {
          const offset = text.length;
          parse(index + delimiter.length, close, inLink);
          if (text.length > offset) {
            spans.push({ type, offset, length: text.length - offset });
          }
          index = close + delimiter.length;
          continue;
        }
      }
      text += char;
      index++;
    }
  };
  parse(0, input.length, false);
  spans.sort((a, b) => a.offset - b.offset || b.length - a.length);
  return { text, spans };
};

/** Format authored text according to its declared dialect. */
export const formatChannelText = (
  text: string,
  format: "plain_text" | "markdown"
): FormattedChannelText =>
  format === "markdown" ? parseChannelMarkdown(text) : { text, spans: [] };
