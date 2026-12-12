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

/** Index of the closing delimiter, skipping escapes and code spans. */
const findClose = (
  input: string,
  from: number,
  end: number,
  delimiter: string,
  wordBoundary: boolean
): number => {
  let index = from;
  while (index < end) {
    const char = input[index]!;
    if (char === "\\") {
      index += 2;
      continue;
    }
    if (char === "`" && delimiter !== "`") {
      const close = input.indexOf("`", index + 1);
      if (close !== -1 && close < end) {
        index = close + 1;
        continue;
      }
    }
    if (
      index > from &&
      input.startsWith(delimiter, index) &&
      index + delimiter.length <= end &&
      !(
        wordBoundary &&
        wordCharacter.test(input[index + delimiter.length] ?? "")
      ) &&
      input[index - 1] !== " "
    ) {
      return index;
    }
    index++;
  }
  return -1;
};

const findLabelClose = (input: string, from: number, end: number): number => {
  let depth = 0;
  for (let index = from; index < end; index++) {
    const char = input[index];
    if (char === "\\") {
      index++;
    } else if (char === "[") {
      depth++;
    } else if (char === "]") {
      if (depth === 0) {
        return index;
      }
      depth--;
    }
  }
  return -1;
};

const emphasis = [
  ["**", "bold", false],
  ["~~", "strikethrough", false],
  ["*", "italic", false],
  ["_", "italic", true],
] as const;

export const parseChannelMarkdown = (input: string): FormattedChannelText => {
  let text = "";
  const spans: ChannelFormatSpan[] = [];
  const parse = (start: number, end: number, inLink: boolean) => {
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
        const labelEnd = findLabelClose(input, index + 1, end);
        if (labelEnd > index + 1 && input[labelEnd + 1] === "(") {
          const urlEnd = input.indexOf(")", labelEnd + 2);
          const url =
            urlEnd !== -1 && urlEnd < end
              ? input.slice(labelEnd + 2, urlEnd)
              : "";
          if (isUrl(url)) {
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
        const close = findClose(
          input,
          index + delimiter.length,
          end,
          delimiter,
          boundary
        );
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
