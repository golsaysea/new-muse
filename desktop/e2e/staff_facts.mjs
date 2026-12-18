// Build 4.0 P11 — what the E2E driver needs from the app's own source, as JSON on stdout: the employee/task tools
// with the permission each asks for, the numbers and sample names the documents quote, and the guide's REST examples.
// Read from the TypeScript sources (bundled in memory), never copied, so the driver cannot drift from the app.
// Usage (from desktop/): node e2e/staff_facts.mjs
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const here = path.dirname(fileURLToPath(import.meta.url));
const entry = `
import { STAFF_TOOLS } from "./src/shared/api/staffTools";
import { API_SCOPE_LABEL } from "./src/shared/api/scope";
import { SCOPE_LABEL } from "./src/shared/api/oauth";
import { FACTS } from "../content/facts";
import { DOCS_AGENTS_STAFF } from "../content/docs/agentsStaff";
import { CHAPTERS, doc } from "../content/index";
import { tl } from "./src/shared/i18n";
const guide = DOCS_AGENTS_STAFF.find((d) => d.slug === "employee-api");
// The words of the consent page, in both of its languages (Vietnamese is the source; {client} stays to be filled in).
const CONSENT = {
  title: "Kết nối {client} với New-muse", done: "Đã kết nối {client}", denied: "Đã hủy kết nối", asked: "Quyền được xin", code: "Mã xác nhận", approve: "Cho phép kết nối", deny: "Hủy kết nối",
  wrong: "Mã chưa đúng — hãy xem lại cửa sổ New-muse rồi nhập lại.",
  trust: "Chỉ tích khi bạn tin ứng dụng này như chính mình. Không tích thì ứng dụng vẫn kết nối được, với các quyền còn lại.",
};
const consent = (locale) => ({
  ...Object.fromEntries(Object.entries(CONSENT).map(([k, v]) => [k, tl(locale, v, { client: "{client}" })])),
  scope: Object.fromEntries(Object.entries(SCOPE_LABEL).map(([k, v]) => [k, tl(locale, v)])),
});
// The articles Build 4.0 added to the guide, as the guide itself holds them: title, chapter, pictures and tables.
const NEW_ARTICLES = ["employees", "tasks-and-codes", "switch-account", "cli", "employee-api", "install-linux"];
const articles = NEW_ARTICLES.map((slug) => {
  const d = doc(slug);
  if (!d) throw new Error("missing article " + slug);
  const chapter = CHAPTERS.find((c) => c.id === d.chapter);
  return {
    slug, title: d.title, chapter: d.chapter, chapterTitle: chapter.title, appRoute: d.appRoute ?? null,
    shots: d.steps.filter((s) => s.shot).length,
    tables: d.steps.filter((s) => s.table).map((s) => ({ caption: s.table.caption, columns: s.table.head.length, rows: s.table.rows.length })),
  };
});
console.log(JSON.stringify({
  articles,
  chapters: [...CHAPTERS].sort((a, b) => a.order - b.order).map((c) => ({ id: c.id, title: c.title })),
  tools: STAFF_TOOLS.map((t) => ({ name: t.name, scope: t.scope })),
  scopeLabel: API_SCOPE_LABEL,
  consentLabel: SCOPE_LABEL,
  consent: { vi: consent("vi"), en: consent("en") },
  facts: { apiDefaultPort: FACTS.apiDefaultPort, placeholderKey: FACTS.placeholderKey, staff: FACTS.staff },
  guideHttp: (guide?.steps ?? []).flatMap((s) => (s.code?.lang === "http" ? [s.code.text] : [])),
}));
`;
const out = await build({ stdin: { contents: entry, resolveDir: path.join(here, ".."), loader: "ts" }, bundle: true, platform: "node", format: "esm", write: false, logLevel: "silent" });
await import(`data:text/javascript;base64,${Buffer.from(out.outputFiles[0].text).toString("base64")}`);
