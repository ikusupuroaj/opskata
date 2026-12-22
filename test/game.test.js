// 角色成長規則（public/assets/js/game-rules.js）：腰帶門檻、只加不減、重置後的計算。
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const ctx = { window: {} };
vm.runInNewContext(fs.readFileSync(path.join(ROOT, "public/assets/js/game-rules.js"), "utf8"), ctx);
const R = ctx.window.GameRules;
const TOTALS = { notes: 40, labs: 36, challenge: false };

const memStore = () => { const m = new Map(); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)) }; };
const ids = (p, n) => Array.from({ length: n }, (_, i) => `${p}${i + 1}`);
const checks = (list, at = "2026-12-01T00:00:00Z") => Object.fromEntries(list.map((id) => [id, at]));
const passed = (list, t = 1000) => Object.fromEntries(list.map((id) => [id, { attempts: 1, best: { passed: 3, total: 3 }, lastAt: t, doneAt: t }]));
const exam = (startedAt, pass) => ({ kind: "full", startedAt, at: startedAt + 1, summary: { percent: pass ? 80 : 40, pass } });

function build({ notes = 0, labs = 0, history = [] }) {
  const N = ids("n", 40), L = ids("l", 36);
  const g = R.merge(R.load(memStore()), { checks: checks(N.slice(0, notes)), noteIds: new Set(N), progress: passed(L.slice(0, labs)), labIds: new Set(L), history });
  return R.summary(g, TOTALS);
}

test("腰帶門檻：修煉值＝筆記×1＋練習題×2", () => {
  assert.equal(build({ notes: 14 }).belt, 0);
  assert.equal(build({ notes: 15 }).belt, 1);
  assert.equal(build({ notes: 15, labs: 10 }).belt, 2); // 35
  assert.equal(build({ notes: 20, labs: 20 }).belt, 3); // 60
  assert.equal(build({ notes: 40, labs: 36 }).max, 112);
});

test("茶帶要考過 1 次模擬考試；黑帶要及格 1 次；短版不算", () => {
  assert.equal(build({ notes: 40, labs: 25 }).belt, 3);
  assert.equal(build({ notes: 40, labs: 25, history: [{ ...exam(5, true), kind: "short" }] }).belt, 3);
  assert.equal(build({ notes: 40, labs: 25, history: [exam(5, false)] }).belt, 4);
  assert.equal(build({ notes: 40, labs: 25, history: [exam(5, false), exam(9, true)] }).belt, 5);
  assert.equal(build({ notes: 10, history: [exam(9, true)] }).belt, 0, "修煉值不夠，及格也不能跳級");
});

test("只加不減：取消讀完、練習紀錄清掉、舊成績被擠掉，紀錄都還在", () => {
  const store = memStore();
  const N = ids("n", 40), L = ids("l", 36);
  let g = R.merge(R.load(store), { checks: checks(N.slice(0, 20)), noteIds: new Set(N), progress: passed(L.slice(0, 10)), labIds: new Set(L), history: [exam(5, true)] });
  R.save(store, g);
  g = R.merge(R.load(store), { checks: {}, noteIds: new Set(N), progress: {}, labIds: new Set(L), history: [] });
  const s = R.summary(g, TOTALS);
  assert.deepEqual([s.notes, s.labs, s.taken, s.passes], [20, 10, 1, 1]);
});

test("不認識的筆記、暖身題、沒全過的題目不算；練習題清單拿不到就不動", () => {
  const g = R.merge(R.load(memStore()), {
    checks: { B1: "2026-12-01T00:00:00Z", ZZ: "2026-12-01T00:00:00Z" }, noteIds: new Set(["B1"]),
    progress: { warm: { best: { passed: 1, total: 1 }, doneAt: 1 }, l1: { best: { passed: 2, total: 3 }, lastAt: 1 }, l2: { best: { passed: 3, total: 3 }, doneAt: 1 } },
    labIds: new Set(["l1", "l2"]),
  });
  assert.deepEqual(Object.keys(g.notes), ["B1"]);
  assert.deepEqual(Object.keys(g.labs), ["l2"]);
  const g2 = R.merge(R.load(memStore()), { progress: { l2: { best: { passed: 3, total: 3 }, doneAt: 1 } } });
  assert.deepEqual(Object.keys(g2.labs), []);
});

test("重置：保留角色選擇；只算重置以後完成的", () => {
  const N = ids("n", 40), L = ids("l", 36);
  let g = R.merge(R.load(memStore()), { checks: checks(N.slice(0, 30)), noteIds: new Set(N), progress: passed(L.slice(0, 20), 1000), labIds: new Set(L), history: [exam(500, true)] });
  g.char = "b4";
  g = R.reset(g, Date.parse("2026-12-10T00:00:00Z"));
  assert.equal(g.char, "b4");
  const after = Date.parse("2026-12-11T00:00:00Z");
  g = R.merge(g, {
    checks: { ...checks(N.slice(0, 30)), n31: "2026-12-11T00:00:00Z" }, noteIds: new Set(N),
    progress: { ...passed(L.slice(0, 20), 1000), l1: { best: { passed: 3, total: 3 }, doneAt: 1000, lastAt: after } }, labIds: new Set(L),
    history: [exam(500, true)],
  });
  let s = R.summary(g, TOTALS);
  assert.deepEqual([s.notes, s.labs, s.taken], [1, 0, 0], "重置前就過的題目，重置後只按驗證（best 沒退步）不能算回來");
  assert.equal(R.recordPass(g, "l1", { passed: 2, total: 3 }, new Set(L)), false, "驗證沒全過不算");
  assert.equal(R.recordPass(g, "l1", { passed: 3, total: 3 }, new Set(L)), true, "重置後真的再過一次才算");
  assert.equal(R.recordPass(g, "warm", { passed: 1, total: 1 }, new Set(L)), false, "暖身題不算");
  s = R.summary(g, TOTALS);
  assert.deepEqual([s.notes, s.labs], [1, 1]);
});

test("全破要闖關全過（第 3 段前不會全破）；準備度", () => {
  const h = [exam(5, true), exam(9, true)];
  assert.equal(build({ notes: 40, labs: 36, history: h }).full, false);
  const N = ids("n", 40), L = ids("l", 36);
  const g = R.merge(R.load(memStore()), { checks: checks(N), noteIds: new Set(N), progress: passed(L), labIds: new Set(L), history: h });
  const s = R.summary(g, { ...TOTALS, challenge: true });
  assert.equal(s.full, true);
  assert.deepEqual({ ...R.readiness(g, s, TOTALS) }, { mock: true, real: true });
  const g2 = R.merge(R.load(memStore()), { history: [exam(5, true), exam(9, false)] });
  assert.equal(R.readiness(g2, R.summary(g2, TOTALS), TOTALS).real, false);
});

test("全破造型黑帶就解鎖；真正全破另算", () => {
  assert.equal(build({ notes: 40, labs: 25, history: [exam(5, false)] }).costume, false, "茶帶還沒有");
  const s = build({ notes: 40, labs: 25, history: [exam(9, true)] });
  assert.equal(s.costume, true);
  assert.equal(s.full, false);
});

test("裝備等級", () => {
  assert.deepEqual([0, 0.3, 0.6, 0.9, 1].map(R.gear), [null, "木", "鐵", "金", "金"]);
});

// ---------- 每日任務、週連續、匯出匯入 ----------
const day = (s, h = 12) => { const [y, m, d] = s.split("-").map(Number); return new Date(y, m - 1, d, h).getTime(); };
const CTX = {
  noteDomain: { O1: "維運部署", N1: "網路", N2: "網路", S1: "儲存", U1: "使用者與群組", E1: "基本指令", B1: "基礎篇" },
  labDomain: { lo: "維運部署", ln: "網路", ls: "儲存", lu: "使用者與群組", le: "基本指令" },
};
const plain = (x) => JSON.parse(JSON.stringify(x));
const fresh = () => R.load(memStore());
/** 在這些日子各完成 1 個任務 */
const practiced = (...days) => { const g = fresh(); for (const d of days) g.daily[d] = { tasks: ["lab:ops"], done: { "lab:ops": day(d) } }; return g; };
const run = (g, d) => { const s = R.streak(g, day(d)); return [s.weeks, s.best, s.left]; };

test("每日任務：同一天固定 3 個且不重複，隔天三個都換", () => {
  const areas = ["ops", "net", "sto", "usr", "eng", "bas"];
  const list = Array.from({ length: 60 }, (_, i) => R.dayKey(day("2026-12-01") + i * 864e5));
  for (const [i, d] of list.entries()) {
    const t = plain(R.dailyTasks(d, areas));
    assert.deepEqual(plain(R.dailyTasks(d, areas)), t);
    assert.equal(new Set(t).size, 3);
    if (i) assert.ok(plain(R.dailyTasks(list[i - 1], areas)).every((x) => !t.includes(x)), d);
    const none = plain(R.dailyTasks(d, []));
    assert.equal(new Set(none).size, 3);
    assert.ok(none.every((x) => !x.startsWith("note:")), "筆記全讀完就不再出筆記任務");
  }
});

test("每日任務：23:59 與 00:01 分屬兩天；當天任務定下來就不變；沒完成的舊日子不留", () => {
  const g = fresh();
  const late = new Date(2026, 11, 22, 23, 59).getTime(), next = new Date(2026, 11, 23, 0, 1).getTime();
  const a = plain(R.ensureDaily(g, CTX, late).tasks);
  for (const id of Object.keys(CTX.noteDomain)) g.notes[id] = 1;
  assert.deepEqual(plain(R.ensureDaily(g, CTX, late).tasks), a, "當天讀完筆記，任務也不換");
  assert.notDeepEqual(plain(R.ensureDaily(g, CTX, next).tasks), a);
  assert.deepEqual(Object.keys(g.daily), ["2026-12-23"]);
});

test("每日任務完成：只認今天的領域、同一個只蓋一次、不給修煉值；讀過的筆記不算", () => {
  const g = fresh(), now = day("2026-12-22");
  g.daily["2026-12-22"] = { tasks: ["note:net", "lab:sto", "stage:ops"], done: {} };
  const before = R.summary(g, TOTALS).points;
  assert.equal(R.recordDaily(g, "note", "S1", CTX, now), null);
  g.notes.N1 = 1;
  assert.equal(R.recordDaily(g, "note", "N1", CTX, now), null, "以前就讀過");
  delete g.notes.N1;
  assert.equal(R.recordDaily(g, "note", "N2", CTX, now), "note:net");
  assert.equal(R.recordDaily(g, "note", "N1", CTX, now), null, "同一個任務只蓋一次");
  assert.equal(R.recordDaily(g, "lab", "warm", CTX, now), null, "暖身題不算");
  assert.equal(R.recordDaily(g, "lab", "ls", CTX, now), "lab:sto");
  assert.equal(R.recordDaily(g, "stage", "boss", CTX, now), null);
  assert.equal(R.recordDaily(g, "stage", "ops-2", CTX, now), "stage:ops");
  assert.equal(R.summary(g, TOTALS).points, before);
});

test("週連續：週一換週、本週還沒練不算斷、同週多天只算一週", () => {
  // 2026-12-21 是週一
  assert.deepEqual(run(fresh(), "2026-12-22"), [0, 0, 2]);
  assert.deepEqual(run(practiced("2026-12-20"), "2026-12-21"), [1, 1, 2], "週日練、隔天週一：還連著");
  assert.deepEqual(run(practiced("2026-12-20", "2026-12-21"), "2026-12-21"), [2, 2, 2]);
  assert.deepEqual(run(practiced("2026-12-21", "2026-12-24", "2026-12-27"), "2026-12-27"), [1, 1, 2]);
  assert.deepEqual(run(practiced("2026-12-28", "2027-01-04"), "2027-01-05"), [2, 2, 2], "跨年");
  assert.deepEqual(run(practiced("2027-03-01"), "2026-12-22"), [0, 0, 2], "未來的日子不算");
});

test("補簽：每月 2 次自動用、接上但不加週數；補不起來就重新開始，最佳紀錄保留", () => {
  // 12 月的週一：7、14、21、28；11 月：2、9、16、23、30
  let g = practiced("2026-12-01", "2026-12-22"); // 漏 12/7、12/14 兩週
  assert.deepEqual(run(g, "2026-12-22"), [2, 2, 0]);
  assert.deepEqual(plain(R.streak(g, day("2026-12-22")).marks.map((m) => m.state)).slice(-4), ["done", "fill", "fill", "done"]);
  g = practiced("2026-11-23", "2026-12-01", "2026-12-28"); // 漏 12/7、14、21 三週
  assert.deepEqual(run(g, "2026-12-28"), [1, 2, 2], "補不起來就不白用補簽");
  g = practiced("2026-12-01"); // 之後都沒練
  assert.deepEqual(run(g, "2026-12-22"), [1, 1, 0], "漏 2 週，還接得上");
  assert.deepEqual(run(g, "2026-12-28"), [0, 1, 2], "漏 3 週，重新開始");
  g = practiced("2026-11-09", "2026-12-14"); // 漏 11/16、23、30（11 月 3 週）
  assert.deepEqual(run(g, "2026-12-14"), [1, 1, 2]);
  g = practiced("2026-11-16", "2026-12-21"); // 漏 11/23、30、12/7、14（每月各 2）
  assert.deepEqual(run(g, "2026-12-21"), [2, 2, 0], "跨月各用各的額度");
});

function realistic() {
  const s = memStore();
  const g = fresh();
  Object.assign(g, { char: "c2", seenBelt: 1, notes: { N1: 1000, S1: 2000 }, labs: { ls: 3000 }, exams: { 5: { at: 6, percent: 80, pass: true } }, stages: { "net-1": { at: 9, gold: true } }, labDomain: CTX.labDomain });
  g.daily["2026-12-21"] = { tasks: ["note:net", "lab:sto", "stage:ops"], done: { "note:net": 1000 } };
  R.save(s, g);
  s.setItem("lp.check.v1", JSON.stringify(checks(["N1", "S1"])));
  s.setItem("lp.progress.v1", JSON.stringify({ ls: { attempts: 2, best: { passed: 3, total: 3 }, lastAt: 3000, doneAt: 3000 }, warm: { attempts: 1, best: { passed: 1, total: 2 }, lastAt: 5, doneAt: null } }));
  return s;
}
const KEYS = ["lp.game.v1", "lp.check.v1", "lp.progress.v1"];
const dump = (s) => KEYS.map((k) => JSON.parse(s.getItem(k)));

test("匯出後清掉資料再匯入：三份紀錄完全還原；重複匯入不會變多", () => {
  const src = realistic(), text = JSON.stringify(R.exportData(src));
  const { data, skipped, error } = R.parseBackup(text);
  assert.equal(error, undefined);
  assert.equal(skipped, 0);
  const dst = memStore();
  const seen = R.load(dst); seen.char = "b2"; R.ensureDaily(seen, CTX, day("2026-12-21")); R.save(dst, seen); // 清掉後先開過網頁
  for (let i = 0; i < 2; i++) {
    assert.equal(R.applyBackup(dst, data), true);
    const [g, c, p] = dump(dst), [g0, c0, p0] = dump(src);
    delete g0.labDomain;
    assert.deepEqual(g, g0);
    assert.deepEqual(c, { N1: "2026-12-01T00:00:00.000Z", S1: "2026-12-01T00:00:00.000Z" });
    assert.deepEqual(Object.keys(c), Object.keys(c0));
    assert.deepEqual(p, p0);
  }
});

test("合併：兩邊都保留、取較好的，角色用目前的", () => {
  const { data } = R.parseBackup(JSON.stringify(R.exportData(realistic())));
  const dst = memStore(), g = fresh();
  Object.assign(g, { char: "a3", notes: { N1: 500, U1: 1 }, exams: { 5: { at: 6, percent: 40, pass: false } }, stages: { "net-1": { at: 4, gold: false }, boss: { at: 1, gold: false } } });
  R.save(dst, g);
  dst.setItem("lp.progress.v1", JSON.stringify({ warm: { attempts: 7, best: { passed: 2, total: 2 }, lastAt: 9, doneAt: 9 } }));
  assert.equal(R.applyBackup(dst, data), true);
  const [m, , p] = dump(dst);
  assert.equal(m.char, "a3");
  assert.deepEqual(m.notes, { N1: 500, U1: 1, S1: 2000 });
  assert.equal(m.exams[5].pass, true);
  assert.deepEqual(m.stages, { "net-1": { at: 4, gold: true }, boss: { at: 1, gold: false } });
  assert.deepEqual(p.warm, { attempts: 7, best: { passed: 2, total: 2 }, lastAt: 9, doneAt: 9 });
  assert.equal(p.ls.doneAt, 3000);
});

test("重置過的紀錄匯出再匯入，重置以前的項目不會自己跑回來", () => {
  const src = realistic();
  R.save(src, R.reset(R.load(src), Date.parse("2026-12-10T00:00:00Z")));
  const dst = memStore();
  R.applyBackup(dst, R.parseBackup(JSON.stringify(R.exportData(src))).data);
  const g = R.merge(R.load(dst), { checks: JSON.parse(dst.getItem("lp.check.v1")), progress: JSON.parse(dst.getItem("lp.progress.v1")), labIds: new Set(["ls"]) });
  assert.deepEqual([Object.keys(g.notes).length, Object.keys(g.labs).length], [0, 0]);
});

test("壞檔：整份拒絕；個別壞資料略過，不帶進瀏覽器", () => {
  const good = R.exportData(realistic()), text = JSON.stringify(good);
  const bad = ["", "abc", "null", "[]", "{}", text.slice(0, -20), JSON.stringify({ ...good, app: "x" }), JSON.stringify({ ...good, v: 2 }), JSON.stringify({ ...good, game: [] }),
    JSON.stringify({ ...good, game: { ...good.game, v: 9 } }), JSON.stringify({ ...good, checks: null }), JSON.stringify({ ...good, progress: undefined })];
  for (const t of bad) { const r = R.parseBackup(t); assert.ok(r.error, t.slice(0, 40)); assert.equal(r.data, undefined); }
  assert.equal(R.parseBackup("\uFEFF" + text).error, undefined, "開頭有 BOM 也讀得懂");
  const x = JSON.parse(text);
  x.game.notes["<img src=x>"] = 1; x.game.labs.ls = "abc"; x.game.stages.fake = { at: 1 }; x.game.char = "<b>";
  x.game.daily["2026-02-30"] = { tasks: [], done: {} };
  x.checks.N9 = "not a date"; x.progress.p1 = { best: { passed: "<i>", total: 3 } };
  const mixed = JSON.stringify(x).replace('"checks":{', '"checks":{"__proto__":"2026-12-01T00:00:00Z",');
  const { data, skipped } = R.parseBackup(mixed);
  assert.equal(skipped, 7);
  assert.deepEqual(Object.keys(data.game.notes), ["N1", "S1"]);
  assert.deepEqual([Object.keys(data.game.labs).length, data.game.stages.fake, data.game.char, data.progress.p1, data.checks.N9], [0, undefined, null, undefined, undefined]);
});

test("匯入寫到一半失敗：三份紀錄都還原成匯入前", () => {
  const { data } = R.parseBackup(JSON.stringify(R.exportData(realistic())));
  for (let failAt = 1; failAt <= 3; failAt++) {
    const m = new Map([["lp.game.v1", JSON.stringify({ ...plain(fresh()), notes: { U1: 1 } })], ["lp.check.v1", '{"U1":"2026-12-01T00:00:00.000Z"}']]);
    const before = JSON.stringify([...m].sort());
    let n = 0;
    const store = { getItem: (k) => m.get(k) ?? null, removeItem: (k) => m.delete(k), setItem: (k, v) => { if (++n === failAt) throw new Error("QuotaExceeded"); m.set(k, v); } };
    assert.equal(R.applyBackup(store, data), false);
    assert.equal(JSON.stringify([...m].sort()), before, `第 ${failAt} 次寫入失敗`);
  }
});

test("成長紀錄裡壞掉的每日任務讀進來會清掉", () => {
  const s = memStore();
  s.setItem(R.KEY, JSON.stringify({ v: 1, daily: { x: 1, "2026-12-22": { tasks: ["<b>", "lab:net", "lab:bas"], done: { "lab:net": "x", "note:bas": 5 } } } }));
  assert.deepEqual(plain(R.load(s).daily), { "2026-12-22": { tasks: ["lab:net"], done: { "note:bas": 5 } } });
});

test("匯入檔的角色代號與重置時間亂寫：不會弄壞畫面，也不會讓之後的進度不計", () => {
  const good = plain(R.exportData(realistic()));
  for (const char of ["constructor", "toString", "zz", 5]) assert.equal(R.parseBackup(JSON.stringify({ ...good, game: { ...good.game, char } })).data.game.char, null);
  const s = memStore();
  s.setItem(R.KEY, JSON.stringify({ v: 1, char: "constructor", resetAt: 9e15 }));
  assert.equal(R.load(s).char, null, "已經寫壞的紀錄也救得回來");
  assert.ok(R.load(s).resetAt <= Date.now());
  const { data } = R.parseBackup(JSON.stringify({ ...good, game: { ...good.game, resetAt: 9e15 } }));
  assert.ok(data.game.resetAt <= Date.now());
});

test("重置後匯出、清掉資料再匯入：重置前的模擬考試不會從伺服器紀錄復活，之後的照算", () => {
  const src = realistic(), cut = Date.parse("2026-12-10T00:00:00Z");
  R.save(src, R.reset(R.load(src), cut));
  const dst = memStore(), history = [exam(500, true), exam(cut + 5, true)];
  R.save(dst, R.merge(R.load(dst), { history })); // 清掉後先開網頁，伺服器紀錄先併進來
  R.applyBackup(dst, R.parseBackup(JSON.stringify(R.exportData(src))).data);
  assert.deepEqual(Object.keys(R.merge(R.load(dst), { history }).exams), [String(cut + 5)]);
});

test("合併進舊日子改變補簽分配時，最佳週數不下降", () => {
  const dst = memStore(), g = practiced("2026-10-14", "2026-11-05"), now = "2026-11-05";
  g.bestWeeks = R.streak(g, day(now)).best;
  assert.equal(g.bestWeeks, 2);
  R.save(dst, g);
  const other = memStore(); R.save(other, practiced("2026-10-03"));
  R.applyBackup(dst, R.parseBackup(JSON.stringify(R.exportData(other))).data);
  assert.equal(R.streak(R.load(dst), day(now)).best, 2);
});
