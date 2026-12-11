// 學習筆記與網站頁面的靜態檢查：清單和檔案對得上、每份筆記結構完整、連結不斷、沒有內嵌程式（CSP 會擋）。
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PUB = path.join(ROOT, "public");
const LEARN = path.join(PUB, "learn");

// lfcs.js 是給瀏覽器用的（掛在 window 上），在沙盒裡執行取出資料
function loadLfcs() {
  const sandbox = { window: {}, localStorage: { getItem: () => null, setItem() {} } };
  vm.runInNewContext(fs.readFileSync(path.join(PUB, "assets/js/lfcs.js"), "utf8"), sandbox);
  return sandbox.window.LFCS;
}
const L = loadLfcs();
const SECTIONS = ["exam", "concept", "commands", "steps", "persist", "trouble", "docs", "rhel", "quiz", "practice"];
const noteFiles = fs.readdirSync(LEARN).filter((f) => f.endsWith(".html") && f !== "index.html");

test("考試範圍：5 個領域共 34 項能力，基礎篇 6 項，代號不重複", () => {
  assert.equal(L.DOMAINS.length, 5);
  assert.equal(L.DOMAINS.reduce((n, d) => n + d.comps.length, 0), 34);
  assert.equal(L.BASICS.length, 6);
  const ids = L.all().map((c) => c.id);
  assert.equal(new Set(ids).size, ids.length);
});

test("每一題的 competencyId 都在考試範圍裡", () => {
  const known = new Set(L.all().map((c) => c.id));
  for (const dir of fs.readdirSync(path.join(ROOT, "labs"))) {
    const f = path.join(ROOT, "labs", dir, "lab.json");
    if (!fs.existsSync(f)) continue;
    const lab = JSON.parse(fs.readFileSync(f, "utf8"));
    if (lab.warmup) continue;
    assert.ok(known.has(lab.competencyId), `${dir} 的 competencyId ${lab.competencyId} 不在 lfcs.js`);
  }
});

test("筆記清單（lfcs.js 的 NOTES）和 learn/ 底下的檔案一一對應", () => {
  // L 來自沙盒，陣列不是同一個 Array，先轉成本地陣列再比
  const listed = JSON.parse(JSON.stringify(L.all().filter((c) => L.hasNote(c.id)).map((c) => `${c.id}.html`))).sort();
  assert.deepEqual(noteFiles.slice().sort(), listed);
});

for (const f of noteFiles) {
  test(`筆記 ${f}：代號、十個段落、可執行指令、版權與實測說明`, () => {
    const html = fs.readFileSync(path.join(LEARN, f), "utf8");
    const id = f.replace(/\.html$/, "");
    assert.match(html, new RegExp(`<article class="note" data-comp="${id}"`));
    const h2 = [...html.matchAll(/<h2 id="([a-z]+)">/g)].map((m) => m[1]);
    assert.deepEqual(h2, SECTIONS, "十個段落的順序與 id");
    assert.ok(/<pre data-run>/.test(html), "至少一個標 data-run 的指令區塊（scripts/run-note.js 會拿去實機執行）");
    assert.ok(html.includes('id="related"') && html.includes('id="note-next"'), "相關練習題與上一篇／下一篇的位置");
    assert.ok(html.includes("實測"), "要寫明在哪個版本實測過");
    const rel = html.match(/data-related="([^"]+)"/)?.[1];
    if (rel) for (const r of rel.split(",")) assert.ok(L.find(r.trim()), `data-related 的 ${r} 不存在`);
  });
}

// 所有頁面：本站內的相對連結都要指到存在的檔案；不能有內嵌 <script>（網站的 CSP 只允許 script-src 'self'）
const pages = [...fs.readdirSync(PUB).filter((f) => f.endsWith(".html")), ...fs.readdirSync(LEARN).filter((f) => f.endsWith(".html")).map((f) => `learn/${f}`)];
for (const p of pages) {
  test(`頁面 ${p}：連結與資源存在、沒有內嵌程式`, () => {
    const html = fs.readFileSync(path.join(PUB, p), "utf8");
    assert.ok(!/<script(?![^>]*\bsrc=)[^>]*>/.test(html), "有內嵌 <script>");
    assert.ok(!/\son[a-z]+="/.test(html), "有 onclick 之類的內嵌事件");
    for (const m of html.matchAll(/(?:href|src)="([^"#?:]+)(?:[?#][^"]*)?"/g)) {
      const target = path.normalize(path.join(path.dirname(path.join(PUB, p)), m[1]));
      const file = m[1].endsWith("/") ? path.join(target, "index.html") : target;
      assert.ok(file.startsWith(PUB), `${m[1]} 指到網站外面`);
      assert.ok(fs.existsSync(file), `${p} 的連結 ${m[1]} 找不到檔案`);
    }
  });
}

// 實跑紀錄：每份筆記的指令都要在全新測試機實際跑過（scripts/note-vm.sh 成功時自動寫進 docs/note-runs.json）。
// 紀錄的指紋和目前筆記指令不同＝改了指令卻沒重跑，這裡會失敗。
test("每份筆記都有實跑紀錄，而且指令和實跑的版本相同", async () => {
  const { noteHash } = await import("../scripts/record-note-run.js");
  const logFile = path.join(ROOT, "docs", "note-runs.json");
  const log = fs.existsSync(logFile) ? JSON.parse(fs.readFileSync(logFile, "utf8")) : {};
  const problems = [];
  for (const f of noteFiles) {
    const id = f.replace(/\.html$/, "");
    const r = log[id];
    if (!r) { problems.push(`${id}：沒有實跑紀錄`); continue; }
    if (r.result !== "pass") problems.push(`${id}：紀錄不是通過`);
    if (r.hash !== noteHash(path.join(LEARN, f))) problems.push(`${id}：指令改過，要用 scripts/note-vm.sh 重跑（上次實跑 ${r.date}）`);
  }
  assert.deepEqual(problems, []);
});
