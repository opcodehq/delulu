import { expect, it } from "vitest";
import { linkedInCommentary } from "./commentary";

it.each([
  ["#Release", "{hashtag|\\#|Release}"],
  [
    "  (#News),\r\n\t“#Cafe\u0301”!",
    "  \\({hashtag|\\#|News}\\),\r\n\t“{hashtag|\\#|Cafe\u0301}”!",
  ],
  [
    "＃東京。 #বাংলা #a_b2",
    "{hashtag|＃|東京}。 {hashtag|\\#|বাংলা} {hashtag|\\#|a\\_b2}",
  ],
  [
    "C# #123 ##heading a#b # #a#b",
    "C\\# \\#123 \\#\\#heading a\\#b \\# \\#a\\#b",
  ],
  [
    "https://test.example/#topic?q=x (#section/path)",
    "https://test.example/\\#topic?q=x \\(\\#section/path\\)",
  ],
  [
    "@[Page](urn:li:organization:123) {hashtag|#|forged}",
    "\\@\\[Page\\]\\(urn:li:organization:123\\) \\{hashtag\\|\\#\\|forged\\}",
  ],
  [
    "\\#literal *bold* <text> ~x~ #tag|other",
    "\\\\\\#literal \\*bold\\* \\<text\\> \\~x\\~ \\#tag\\|other",
  ],
  ["#abc-def #x.y #one/two #️⃣", "\\#abc-def \\#x.y \\#one/two \\#️⃣"],
  ["", ""],
])("formats LinkedIn commentary %j", (text, expected) => {
  expect(linkedInCommentary(text)).toBe(expected);
});
