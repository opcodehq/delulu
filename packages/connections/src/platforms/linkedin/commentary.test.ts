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

it("annotates only selected names alongside Unicode, punctuation, hashtags and literal markup", () => {
  const text = "🌱 Jane, Jane and A_[B] #News @[X](urn:li:person:X)";
  expect(
    linkedInCommentary(text, [
      {
        start: text.lastIndexOf("Jane"),
        name: "Jane",
        urn: "urn:li:person:A1",
      },
      {
        start: text.indexOf("A_"),
        name: "A_[B]",
        urn: "urn:li:organization:42",
      },
    ])
  ).toBe(
    "🌱 Jane, @[Jane](urn:li:person:A1) and @[A\\_\\[B\\]](urn:li:organization:42) {hashtag|\\#|News} \\@\\[X\\]\\(urn:li:person:X\\)"
  );
});

it("does not turn partial words around mentions into new hashtags", () => {
  expect(
    linkedInCommentary("#GoJane#News #Live", [
      { start: 3, name: "Jane", urn: "urn:li:person:AB" },
    ])
  ).toBe("\\#Go@[Jane](urn:li:person:AB)\\#News {hashtag|\\#|Live}");
});
