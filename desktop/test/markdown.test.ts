import { describe, expect, it } from "vitest";
import { parseInline, parseMarkdown, plainText } from "../src/shared/markdown";

describe("Muse answer Markdown", () => {
  it("bold markers never show as ** in a heading-like line", () => {
    const b = parseMarkdown("**1. Tin hot toàn cầu**\n- **Anthropic:** nghiên cứu");
    expect(b[0]).toEqual({ t: "p", c: [{ t: "strong", c: [{ t: "text", v: "1. Tin hot toàn cầu" }] }] });
    expect(b[1].t).toBe("ul");
  });
  it("widget token becomes a widget block, not raw text", () => {
    const b = parseMarkdown("Xin chào\n\n[[hatch_widget:widget-e0bf7453-b16e]]");
    expect(b.map((x) => x.t)).toEqual(["p", "widget"]);
  });
  it("HTML stays literal text", () => {
    const b = parseMarkdown("<img src=x onerror=alert(1)>");
    expect(b).toEqual([{ t: "p", c: [{ t: "text", v: "<img src=x onerror=alert(1)>" }] }]);
  });
  it("bold-only line followed by text splits into title + paragraph", () => {
    expect(parseMarkdown("**3. Viral**\nThí nghiệm").map((x) => x.t)).toEqual(["p", "p"]);
  });
  it("tables and ordered lists parse", () => {
    const b = parseMarkdown("| a | b |\n|---|---|\n| 1 | 2 |\n\n3. x\n4. y");
    expect(b[0]).toMatchObject({ t: "table", rows: [[[{ v: "1" }], [{ v: "2" }]]] });
    expect(b[1]).toMatchObject({ t: "ol", start: 3 });
  });
  it("copy text drops markers", () => {
    expect(plainText("**A** và *b*\n[[hatch_widget:w-1]]")).toBe("A và b");
  });
  it("_underscore_ emphasis works between words, never inside one", () => {
    expect(parseInline("2. _Thử tưởng tượng_…")).toEqual([{ t: "text", v: "2. " }, { t: "em", c: [{ t: "text", v: "Thử tưởng tượng" }] }, { t: "text", v: "…" }]);
    expect(parseInline("__đậm__ rồi")).toEqual([{ t: "strong", c: [{ t: "text", v: "đậm" }] }, { t: "text", v: " rồi" }]);
    expect(parseInline("snake_case_name và tệp_của_tôi.md")).toEqual([{ t: "text", v: "snake_case_name và tệp_của_tôi.md" }]);
    expect(parseInline("a _ b _ c")).toEqual([{ t: "text", v: "a _ b _ c" }]);
  });
  it("HTML with __names__ inside stays one literal text", () => {
    const html = '<script>window.__pwned = 1</script><img src=x onerror="window.__pwned = 2">';
    expect(parseMarkdown(html)).toEqual([{ t: "p", c: [{ t: "text", v: html }] }]);
  });
  it("[label](address) is a link only for http(s)", () => {
    expect(parseInline("[xem mẫu](https://example.com/mau).")).toEqual([{ t: "link", url: "https://example.com/mau", c: [{ t: "text", v: "xem mẫu" }] }, { t: "text", v: "." }]);
    expect(parseInline("[**đậm**](http://a.example/x?y=1)")).toEqual([{ t: "link", url: "http://a.example/x?y=1", c: [{ t: "strong", c: [{ t: "text", v: "đậm" }] }] }]);
    for (const bad of ["[bấm](javascript:alert(1))", "[bấm](file:///C:/Windows)", "[bấm](data:text/html,x)", "[bấm](//evil.example)", "[bấm](new-muse://x)"]) {
      const flat = JSON.stringify(parseInline(bad));
      expect(flat, bad).not.toContain('"link"');
    }
    expect(parseInline("[a](javascript:alert(1))")).toEqual([{ t: "text", v: "[a](javascript:alert(1))" }]);
  });
  it("copy text keeps a link's address beside its label", () => {
    expect(plainText("Xem [mẫu](https://example.com/mau) và _nhấn_ **mạnh**")).toBe("Xem mẫu (https://example.com/mau) và nhấn mạnh");
    expect(plainText("[https://a.example](https://a.example)")).toBe("https://a.example");
    expect(plainText("[a](javascript:alert(1)) snake_case_name")).toBe("[a](javascript:alert(1)) snake_case_name");
  });
});
