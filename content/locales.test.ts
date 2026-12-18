import { describe, expect, it } from "vitest";
import { collect } from "../scripts/i18n/extract";
import { routeByPath } from "./routes";
import { HOME } from "./copy";
import { pick, registerLocale } from "./i18n";
import ja from "./locales/ja";
import zh from "./locales/zh";

// Build 5.2: Chinese and Japanese visitors must never get an English sentence in the middle of a translated page.
describe("Chinese and Japanese dictionaries", () => {
  for (const [locale, dict] of [["zh", zh], ["ja", ja]] as const) {
    it(`${locale}: every website and guide string without an inline translation has one in the dictionary`, () => {
      const missing = [...collect(locale).keys()].filter((en) => !dict[en]?.trim());
      expect(missing).toEqual([]);
    });
    it(`${locale}: translations keep the placeholders, code and links of the English text`, () => {
      const tokens = (s: string) => [...s.matchAll(/\{[a-zA-Z0-9_]+\}|`[^`]+`|\]\([^)]+\)/g)].map((m) => m[0]).sort();
      const broken = Object.entries(dict).filter(([en, tr]) => tokens(en).join("|") !== tokens(tr).join("|")).map(([en]) => en.slice(0, 80));
      expect(broken).toEqual([]);
    });
    it(`${locale}: the homepage clip labels are translated and the page shows the English clips`, () => {
      registerLocale(locale, dict);
      expect(HOME.mediaLocale(locale)).toBe("en");
      for (const path of ["/docs/install", "/use-cases/short-ads", "/agents/cursor"]) {
        const route = routeByPath(path); expect(route).toBeDefined();
        expect(pick(route!.title, locale)).toMatch(/[\u3040-\u30ff\u4e00-\u9fff]/);
      }
      for (const s of HOME.showcase.en) expect(pick({ en: s.label, vi: s.label }, locale)).not.toBe(s.label);
    });
  }
  it("Chinese has no Japanese kana", () => {
    expect(Object.values(zh).filter((v) => /[\u3041-\u3096\u30a1-\u30fa]/.test(v))).toEqual([]);
  });
  it("Vietnamese pages keep their own clips", () => {
    expect(HOME.mediaLocale("vi")).toBe("vi");
  });
});
