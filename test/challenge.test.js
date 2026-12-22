// 闖關挑戰：題庫格式（public/assets/quiz/）、出處、連續指令實跑紀錄、過關規則、成長紀錄。
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const ctx = { window: {} };
for (const f of ["game-rules.js", "challenge-rules.js"]) vm.runInNewContext(fs.readFileSync(path.join(ROOT, "public/assets/js", f), "utf8"), ctx);
const Q = ctx.window.ChallengeRules, R = ctx.window.GameRules;
const json = (p) => JSON.parse(fs.readFileSync(path.join(ROOT, p), "utf8"));
const bank = Object.fromEntries([...Object.values(Q.BANKS), "boss"].map((n) => [n, json(`public/assets/quiz/${n}.json`)]));
const all = Object.values(Q.BANKS).flatMap((n) => bank[n]);
const runs = json("docs/quiz-runs.json").items;
const stage = (id) => [...Q.stageQuestions(bank, id)]; // 轉成本地陣列

test("各關題數：第 1 關 10 題；第 2 關 6 題＋連續指令 3 題（放最後）；魔王關 12 題含 2 題連續指令", () => {
  assert.equal(R.STAGES.length, 11);
  for (const id of R.STAGES.filter((s) => s !== "boss")) {
    const list = stage(id);
    assert.equal(list.length, id.endsWith("-1") ? 10 : 9, id);
    assert.deepEqual(list.map((q) => !!q.chain), list.map((_, i) => id.endsWith("-2") && i >= 6), id);
  }
  const boss = stage("boss");
  assert.equal(bank.boss.length, 12);
  assert.equal(new Set(bank.boss).size, 12);
  assert.equal(boss.length, 12, "魔王關清單裡有找不到的題目");
  assert.equal(boss.filter((q) => q.chain).length, 2);
  for (const k of Object.values(Q.BANKS)) assert.ok(boss.some((q) => q.id.startsWith(`${k}-`)), `魔王關缺領域 ${k}`);
});

test("每一題：id 不重複、格式正確、選項不重複、有講解", () => {
  assert.equal(all.length, 95);
  assert.equal(new Set(all.map((q) => q.id)).size, all.length);
  for (const q of all) {
    assert.ok(Q.valid(q), q.id);
    for (const c of q.chain ? q.steps : [q]) assert.equal(new Set(c.opts.map((o) => o.trim())).size, c.opts.length, `${q.id} 選項重複`);
    assert.ok(q.exp.trim().length > 10, `${q.id} 講解`);
  }
});

test("單選題不能靠長度猜：正解最多比次長的選項長 15%，單獨最長的不超過四分之一", () => {
  const width = (t) => [...t].reduce((n, c) => n + (c.codePointAt(0) > 0x2e7f ? 2 : 1), 0); // 中文與全形標點算兩格
  const single = all.filter((q) => !q.chain);
  const longest = single.filter((q) => {
    const right = width(q.opts[q.a]), other = Math.max(...q.opts.filter((_, i) => i !== q.a).map(width));
    assert.ok(right <= other * 1.15, `${q.id} 正解明顯比其他選項長（${right} 比 ${other}）`);
    return right > other;
  });
  assert.ok(longest.length <= single.length / 4, `正解單獨最長的有 ${longest.length} 題：${longest.map((q) => q.id).join(" ")}`);
});

test("出處：筆記段落或練習題要存在", () => {
  for (const q of all) {
    const s = Q.source(q.src);
    assert.ok(s, `${q.id} 出處格式`);
    if (s.lab) assert.ok(fs.existsSync(path.join(ROOT, "labs", s.lab, "lab.json")), `${q.id} 練習題 ${s.lab}`);
    else assert.ok(fs.readFileSync(path.join(ROOT, "public/learn", `${s.note}.html`), "utf8").includes(`id="${s.anchor}"`), `${q.id} 筆記段落 ${q.src}`);
  }
});

test("連續指令：完整指令和實跑紀錄一致，每段正解依序出現在指令裡", () => {
  const chains = all.filter((q) => q.chain);
  assert.equal(chains.length, 15);
  for (const q of chains) {
    const run = runs[q.id];
    assert.ok(run && /^pass/.test(run.result), `${q.id} 沒有通過的實跑紀錄`);
    assert.equal(run.cmdSha256, crypto.createHash("sha256").update(q.fullCmd).digest("hex"), `${q.id} 指令改過，要重跑`);
    const gaps = [...Q.joiners(q)];
    assert.equal(q.steps.map((s, i) => gaps[i] + s.opts[s.a]).join("") + gaps.at(-1), q.fullCmd, q.id);
  }
});

test("過關規則：每題答對一次才過；答錯排到最後重出、連擊減半", () => {
  const s = Q.create(3);
  Q.resolve(s, true, { practice: true }); Q.next(s);
  Q.resolve(s, true, { practice: true }); Q.next(s);
  assert.equal(s.score, 110 + 120);
  Q.loseHeart(s); Q.resolve(s, false);
  assert.deepEqual([s.hearts, s.combo, s.hp, Q.status(s)], [2, 1, 1, "play"]);
  assert.deepEqual([...s.queue], [2], "答錯的題回到最後");
  Q.next(s); Q.resolve(s, true, { practice: true });
  assert.deepEqual([s.hp, Q.status(s), s.max], [0, "clear", 2]);
});

test("過關規則：愛心用完就結束；快答加分、時限與放寬", () => {
  const s = Q.create(5);
  for (let i = 0; i < 3; i++) { Q.loseHeart(s); Q.resolve(s, false); if (i < 2) Q.next(s); }
  assert.deepEqual([s.hearts, Q.status(s)], [0, "fail"]);
  assert.equal(s.queue.length, 4, "愛心用完的那題不再排回去");
  const fast = Q.create(1);
  Q.resolve(fast, true, { used: 10, limit: 20 });
  assert.equal(fast.score, 135);
  assert.deepEqual([Q.limit({}), Q.limit({ chain: true }), Q.limit({}, true), Q.limit({ chain: true }, true)], [20, 12, 30, 18]);
});

test("壞掉的題目與不認得的關卡不出題", () => {
  const q = bank.U[0];
  for (const bad of [null, { ...q, a: 9 }, { ...q, opts: ["x"] }, { ...q, src: "javascript:alert(1)" }, { ...q, exp: "" }]) assert.equal(Q.valid(bad), false);
  assert.equal(stage("zzz-1").length, 0);
});

const memStore = (v) => ({ getItem: () => v, setItem: (k, x) => { v = x; } });

test("闖關紀錄：只加不減、金邊保留、全過接全破、重置清掉", () => {
  const g = R.load(memStore(null));
  assert.equal(R.recordStage(g, "ops-1", 2, false, 100), true);
  assert.equal(R.recordStage(g, "ops-1", 3, false, 200), true);
  assert.equal(R.recordStage(g, "ops-1", 1, false, 300), false);
  assert.deepEqual({ ...g.stages["ops-1"] }, { at: 100, gold: true });
  assert.equal(R.recordStage(g, "xx-1", 3), false);
  assert.equal(R.recordStage(g, "ops-2", 0), false);
  assert.equal(R.domainStars(g, "ops"), 0);
  R.recordStage(g, "ops-2", 1);
  assert.equal(R.domainStars(g, "ops"), 1);
  assert.equal(R.challengeDone(g), false);
  for (const id of R.STAGES) R.recordStage(g, id, 3);
  assert.equal(R.challengeDone(g), true);
  assert.equal(R.challengeDone(R.reset(g)), false);
});

test("瀏覽器裡的闖關紀錄格式不對就丟掉", () => {
  const load = (stages) => ({ ...R.load(memStore(JSON.stringify({ v: 1, stages }))).stages });
  assert.deepEqual(load("x"), {});
  assert.deepEqual(load([1]), {});
  assert.deepEqual(Object.keys(load({ boss: { at: 1, gold: "yes" }, "ops-1": true, "net-1": { at: "1" }, evil: { at: 1 } })), ["boss"]);
  assert.equal(load({ boss: { at: 1, gold: "yes" } }).boss.gold, false);
});

test("練習模式：過關照算、不給金邊；已有的金邊不收回；兩關都金邊才有第二顆 ★", () => {
  const g = R.load({ getItem: () => null });
  assert.equal(R.recordStage(g, "net-1", 3, true, 100), true);
  assert.equal(g.stages["net-1"].gold, false);
  R.recordStage(g, "net-2", 3, false, 200);
  assert.equal(g.stages["net-2"].gold, true);
  assert.equal(R.domainStars(g, "net"), 1, "只有一關金邊");
  R.recordStage(g, "net-1", 2, false, 300);
  assert.equal(R.domainStars(g, "net"), 1, "有計時但掉過愛心，不算金邊");
  assert.equal(R.recordStage(g, "net-1", 3, false, 400), true, "之後計時重打可以補上金邊");
  assert.deepEqual({ ...g.stages["net-1"] }, { at: 100, gold: true });
  assert.equal(R.domainStars(g, "net"), 2);
  assert.equal(R.recordStage(g, "net-1", 3, true, 500), false);
  assert.equal(R.domainStars(g, "net"), 2, "再用練習模式打，金邊還在");
});
