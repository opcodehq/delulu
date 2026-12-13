import { expect, it } from "vitest";
import { matchesArticleHtml } from "./article-verification";

it("accepts HTML serialization differences without dropping the selected article markup", () => {
  expect(
    matchesArticleHtml(
      '<p>Day &amp; night</p>\n<p><img src="https://example.org/a.png" alt="Dusk"></p>',
      "<p id='p1'>\n Day &#38; night\n</p><p><img alt='Dusk' src='https://example.org/a.png' /></p>"
    )
  ).toBe(true);
});

it.each([
  ["<pre><code>a  b</code></pre>", "<pre><code>a b</code></pre>"],
  ["<p>One <strong>word</strong></p>", "<p>One<strong>word</strong></p>"],
  ["<p>One</p><p>Two</p>", "<p>OneTwo</p>"],
  [
    '<p><a href="https://example.org/a">Read</a></p>',
    '<p><a href="https://example.org/b">Read</a></p>',
  ],
  [
    '<img src="https://example.org/a" alt="Dawn">',
    '<img src="https://example.org/a" alt="Dusk">',
  ],
  ["<p>Text</p>", '<p style="display:none">Text</p>'],
])("rejects drift from %s", (expected, actual) => {
  expect(matchesArticleHtml(expected, actual)).toBe(false);
});
