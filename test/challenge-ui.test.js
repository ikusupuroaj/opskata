// 闖關頁的畫面操作：用真的 Chrome 點滑鼠、按鍵盤，從頭玩到尾。規則本身在 challenge.test.js 測。
// 時鐘由測試控制（page.tick），不用真的等 20 秒。沒有 Chrome 的電腦會跳過。
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import { createApp } from "../server/app.js";
import { makeFakeDriver } from "./fake-driver.js";
import { launchChrome, NO_CHROME } from "./chrome.js";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const ctx = { window: {} };
for (const f of ["game-rules.js", "challenge-rules.js"]) vm.runInNewContext(fs.readFileSync(path.join(ROOT, "public/assets/js", f), "utf8"), ctx);
const Q = ctx.window.ChallengeRules, R = ctx.window.GameRules;
const bank = Object.fromEntries([...Object.values(Q.BANKS), "boss"].map((n) => [n, JSON.parse(fs.readFileSync(path.join(ROOT, `public/assets/quiz/${n}.json`), "utf8"))]));
const stage = (id) => [...Q.stageQuestions(bank, id)];
const byText = new Map(Object.values(Q.BANKS).flatMap((k) => bank[k]).map((q) => [q.q, q]));

// 選一個「今天的闖關任務是維運部署」的日子，才驗得到蓋印記
let day = new Date(2026, 0, 5, 12).getTime();
while (R.dailyTasks(R.dayKey(day), [])[2] !== "stage:ops") day += 864e5;

let chrome, app, base, tmp;
before(async () => {
  if (NO_CHROME) return;
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "lp-chal-"));
  app = createApp({ root: ROOT, driver: makeFakeDriver(), stateFile: path.join(tmp, "sessions.json") });
  base = `http://127.0.0.1:${(await app.start({ port: 0, host: "127.0.0.1", sweep: false })).port}`;
  chrome = await launchChrome();
});
after(async () => {
  await chrome?.close();
  await app?.close();
  if (tmp) fs.rmSync(tmp, { recursive: true, force: true });
});

const OPT = ".chal__opts:not(.is-done) .chal__opt";
const GO = "#chal-go";
const MISS = { missing: ["*/assets/game/*"] };

/** 開闖關頁、選好關卡，跑完 play 之後檢查網頁有沒有出錯 */
const ui = (name, { id = "ops-1", ...opts }, play) => test(`闖關畫面：${name}`, { skip: NO_CHROME, timeout: 120000 }, () => chrome.withPage({ clock: day, ...opts }, async (page) => {
  await page.goto(`${base}/challenge.html`);
  await page.wait(() => !!document.querySelector(".chal__title") && !!JSON.parse(localStorage.getItem("lp.game.v1") || "{}").labDomain, "闖關頁沒有準備好");
  await page.click(`.chal__stage[data-id="${id}"]`);
  await play(game(page), page);
  assert.deepEqual(page.errors, [], "網頁出現程式錯誤");
}));

function game(page) {
  const g = {
    /** 畫面上看得到的狀態 */
    see: () => page.run(() => {
      const text = (s) => document.querySelector(s)?.textContent ?? null, foot = document.getElementById("chal-foot");
      return {
        q: text(".chal__q"), result: text(".chal__res h2"), verdict: text(".chal__fb h3"), mine: text(".chal__fb .chal__cmp code"), retry: !!document.querySelector(".chal__retry"),
        hearts: text(".chal__hearts")?.split("❤").length - 1, dots: text(".chal__dots"), hp: text(".chal__hud")?.match(/對手體力 (\d+ \/ \d+)/)?.[1],
        term: text(".chal__term"), options: document.querySelectorAll(".chal__opts:not(.is-done) .chal__opt").length, go: foot.hidden ? null : text("#chal-go"),
      };
    }),
    async question() { const { q } = await g.see(); assert.ok(byText.has(q), `題庫裡沒有這一題：${q}`); return byText.get(q); },
    async start() { await page.click(GO); assert.ok((await g.see()).q, "按開始後沒有出題"); },
    /** 點選項（等過防連點的 0.35 秒，像真人一樣） */
    async pick(k) { await page.tick(400); await page.click(OPT, k); },
    /** 答完一整題，停在講解畫面。wrong：故意答錯（連續指令題錯第一段） */
    async solve(wrong = false) {
      const q = await g.question(), parts = q.chain ? q.steps : [q];
      for (const [i, p] of parts.entries()) await g.pick(wrong && i === 0 ? (p.a + 1) % p.opts.length : p.a);
      return q;
    },
    /** 切換選項：p＝練習模式、r＝放寬時間 */
    async toggle(k) { await page.tick(400); await page.click(`#chal-opt-${k}`); },
    checked: () => page.run(() => ["p", "r"].map((k) => document.getElementById(`chal-opt-${k}`)?.checked)),
    async next() { await page.tick(600); await page.click(GO); },
    /** 從目前這題一路答對到最後，再按「看結果」 */
    async finish() {
      for (let n = 0; n < 30; n++) {
        await g.solve();
        const { go } = await g.see();
        await g.next();
        if (go === "看結果") return g.see();
      }
      throw new Error("答了 30 題還沒結束");
    },
    saved: () => page.run(() => { const v = JSON.parse(localStorage.getItem("lp.game.v1")); return { stages: v.stages, stamps: Object.values(v.daily).flatMap((d) => Object.keys(d.done)) }; }),
  };
  return g;
}

// ---------- 答對、答錯、時間到 ----------
ui("答對扣對手體力、答錯扣愛心；答錯的題排到最後重出，答對才過關", {}, async (g) => {
  const total = stage("ops-1").length;
  await g.start();
  let s = await g.see();
  assert.deepEqual([s.hearts, s.dots, s.hp], [3, "○".repeat(total), `${total} / ${total}`]);

  const first = await g.solve(true);
  s = await g.see();
  assert.deepEqual([s.verdict, s.hearts, s.hp, s.dots], ["✗ 答錯了", 2, `${total} / ${total}`, `↻${"○".repeat(total - 1)}`]);
  await g.next();

  for (let i = 1; i < total; i++) {
    const q = await g.solve();
    assert.notEqual(q.id, first.id, "答錯的題太早重出");
    s = await g.see();
    assert.deepEqual([s.verdict, s.hearts, s.hp, s.go], ["✓ 答對了", 2, `${total - i} / ${total}`, "繼續"]);
    assert.equal(s.dots, `↻${"●".repeat(i)}${"○".repeat(total - 1 - i)}`);
    await g.next();
  }
  s = await g.see();
  assert.deepEqual([s.q, s.retry], [first.q, true], "最後要重出答錯的那一題");
  await g.solve();
  s = await g.see();
  assert.deepEqual([s.dots, s.hp, s.go], ["●".repeat(total), `0 / ${total}`, "看結果"]);
  await g.next();
  assert.match((await g.see()).result, /過關/);
  assert.equal((await g.saved()).stages["ops-1"].gold, false, "掉過愛心不給金邊");
});

ui("20 秒到算答錯；放寬時間是 30 秒", {}, async (g, page) => {
  await g.start();
  await page.tick(19000);
  assert.equal((await g.see()).verdict, null, "還沒到 20 秒");
  await page.tick(1500);
  let s = await g.see();
  assert.deepEqual([s.verdict, s.mine, s.hearts], ["✗ 答錯了", "（時間到，沒有作答）", 2]);
  await g.next();
  await g.toggle("r");
  await page.tick(29000);
  assert.equal((await g.see()).verdict, null, "放寬後還沒到 30 秒");
  await page.tick(1500);
  s = await g.see();
  assert.deepEqual([s.verdict, s.hearts], ["✗ 答錯了", 1]);
});

ui("切換放寬時間不會讓倒數重來：已經用掉的時間照算", {}, async (g, page) => {
  await g.start();
  for (let i = 0; i < 6; i++) { await page.tick(3000); await g.toggle("r"); } // 用掉 20.4 秒，最後停在沒有放寬
  await page.tick(200);
  let s = await g.see();
  assert.deepEqual([s.verdict, s.hearts], ["✗ 答錯了", 2]);
  await g.next();
  await page.tick(14600);
  await g.toggle("r"); // 用掉 15 秒，放寬後還剩 15 秒
  assert.match(await page.run(() => document.querySelector("#chal-tbar i").style.width), /^(49|50)/, "時間條要接著剩下的時間畫，不能先跳回全滿");
  await page.tick(14500);
  assert.equal((await g.see()).verdict, null, "放寬後總共有 30 秒");
  await page.tick(1000);
  s = await g.see();
  assert.deepEqual([s.verdict, s.hearts], ["✗ 答錯了", 1]);
});

ui("連續指令：切換放寬時間也不會重來；換下一段才重新計時", { id: "ops-2" }, async (g, page) => {
  await g.start();
  while (!(await g.question()).chain) { await g.solve(); await g.next(); }
  const q = await g.question();
  await page.tick(9000);
  await g.pick(q.steps[0].a);
  for (let i = 0; i < 4; i++) { await page.tick(2300); await g.toggle("r"); } // 這一段用掉 10.8 秒
  assert.equal((await g.see()).hearts, 3, "上一段用掉的時間不能算進這一段");
  await page.tick(1500);
  assert.equal((await g.see()).hearts, 2, "這一段滿 12 秒要算時間到");
});

ui("極快地連續切換放寬時間，時限照樣會到", {}, async (g, page) => {
  await g.start();
  await page.run(() => document.getElementById("chal-opt-r").focus());
  let used = 0;
  while ((await g.see()).verdict === null && used < 40000) { await page.press("Space", " "); await page.tick(90); used += 90; }
  assert.ok(used >= 20000 && used <= 30200, `用了 ${used / 1000} 秒才到，應該在 20～30 秒`);
  assert.equal((await g.see()).hearts, 2);
});

ui("打開角色面板、開著練習模式的時間不算進倒數", {}, async (g, page) => {
  await g.start();
  await page.tick(10000);
  await page.run(() => { document.getElementById("chal").inert = true; }); // 打開角色狀態面板時 game.js 會這樣設
  await page.tick(60000);
  await page.run(() => { document.getElementById("chal").inert = false; });
  await g.toggle("p");
  await page.tick(60000);
  await g.toggle("p");
  await page.tick(8500);
  assert.equal((await g.see()).verdict, null, "只用掉約 19 秒");
  await page.tick(1500);
  assert.equal((await g.see()).verdict, "✗ 答錯了", "暫停結束後要接著算到 20 秒");
});

// ---------- 連續指令題 ----------
ui("連續指令一段一段接起來；中間錯一段照樣做完，整題要重出", { id: "ops-2" }, async (g, page) => {
  await g.start();
  while (!(await g.question()).chain) { await g.solve(); await g.next(); }

  // 第一題連續指令：全部答對
  const q = await g.question(), gaps = [...Q.joiners(q)];
  let line = "";
  for (const [i, st] of q.steps.entries()) {
    line += gaps[i] + st.opts[st.a];
    await g.pick(st.a);
    const s = await g.see();
    if (i < q.steps.length - 1) {
      assert.ok(s.term.startsWith(`$ ${line}`), `第 ${i + 1} 段後畫面是「${s.term}」`);
      assert.deepEqual([s.q, s.options, s.verdict], [q.q, q.steps[i + 1].opts.length, null]);
    } else assert.deepEqual([s.verdict, s.hearts], ["✓ 答對了", 3]);
  }
  await g.next();

  // 第二題：第一段錯、第二段讓時間到，其餘答對
  const bad = await g.question();
  await g.pick((bad.steps[0].a + 1) % bad.steps[0].opts.length);
  let s = await g.see();
  assert.deepEqual([s.q, s.hearts, s.verdict], [bad.q, 2, null], "錯一段扣一顆愛心，繼續下一段");
  await page.tick(12500);
  s = await g.see();
  assert.deepEqual([s.hearts, s.verdict], [1, null], "每段 12 秒，時間到扣一顆愛心");
  for (const st of bad.steps.slice(2)) await g.pick(st.a);
  s = await g.see();
  assert.deepEqual([s.verdict, s.hearts], ["✗ 答錯了", 1]);
  await g.next();
  await g.solve(); await g.next();
  s = await g.see();
  assert.deepEqual([s.q, s.retry], [bad.q, true], "錯過一段的題要重出");
  assert.match((await g.finish()).result, /過關/);
});

// ---------- 過關紀錄與每日任務 ----------
ui("過關就存紀錄、蓋每日任務印記（不用等按「看結果」）；全對給金邊", {}, async (g) => {
  assert.deepEqual(await g.saved(), { stages: {}, stamps: [] });
  await g.start();
  for (let n = stage("ops-1").length; n > 1; n--) { await g.solve(); await g.next(); }
  assert.deepEqual(await g.saved(), { stages: {}, stamps: [] }, "還剩一題，不能先算過關");
  await g.solve();
  const v = await g.saved();
  assert.deepEqual([Object.keys(v.stages), v.stages["ops-1"].gold, v.stamps], [["ops-1"], true, ["stage:ops"]]);
});

ui("愛心用完不算過關：不存紀錄、不蓋印記，可以立刻重打", {}, async (g) => {
  await g.start();
  for (const left of [2, 1, 0]) {
    await g.solve(true);
    const s = await g.see();
    assert.deepEqual([s.hearts, s.go], [left, left ? "繼續" : "看結果"]);
    await g.next();
  }
  const s = await g.see();
  assert.deepEqual([s.result, s.go], ["愛心用完了", "立刻重打"]);
  assert.deepEqual(await g.saved(), { stages: {}, stamps: [] });
  await g.next();
  assert.deepEqual([(await g.see()).hearts, (await g.see()).dots], [3, "○".repeat(stage("ops-1").length)]);
});

ui("過關時的「每日任務完成」通知不蓋住題目與按鈕，也不擋點擊", {}, async (g, page) => {
  await page.click("#chal-opt-p"); // 練習模式：下面換尺寸重打時不用管時間
  for (const [w, h] of [[320, 568], [375, 667], [375, 812], [768, 1024], [1000, 700], [1280, 800]]) {
    await page.resize(w, h);
    await page.run(() => { const v = JSON.parse(localStorage.getItem("lp.game.v1")); v.daily = {}; localStorage.setItem("lp.game.v1", JSON.stringify(v)); }); // 今天的任務還沒完成，過關才會再跳通知
    await g.start();
    for (let n = stage("ops-1").length; n > 1; n--) { await g.solve(); await g.next(); }
    await g.solve();
    const seen = await page.run(() => {
      const t = document.querySelector(".gm-toast"), a = t.getBoundingClientRect(), b = document.querySelector(".chal__win").getBoundingClientRect();
      const mid = document.elementFromPoint(a.left + a.width / 2, a.top + a.height / 2);
      return { shown: !t.hidden && a.height > 0, text: t.textContent, inside: a.left >= 0 && a.top >= 0 && a.right <= innerWidth && a.bottom <= innerHeight, covers: a.bottom > b.top && a.top < b.bottom && a.right > b.left && a.left < b.right, blocks: t.contains(mid) };
    });
    assert.deepEqual({ ...seen, text: /每日任務完成/.test(seen.text) }, { shown: true, text: true, inside: true, covers: false, blocks: false }, `${w}x${h}`);
    await g.next();
    assert.match((await g.see()).result, /過關/);
  }
});

// ---------- 練習模式與放寬時間 ----------
ui("練習模式：不計時、過關照算、不給金邊", {}, async (g, page) => {
  await g.toggle("p");
  await g.start();
  await page.tick(120000);
  assert.equal((await g.see()).verdict, null, "練習模式不該時間到");
  assert.match((await g.finish()).result, /過關/);
  const v = await g.saved();
  assert.deepEqual([v.stages["ops-1"].gold, v.stamps], [false, ["stage:ops"]]);
});

ui("打到一半開過練習模式，關掉再打完也不給金邊；重打一場就恢復", {}, async (g, page) => {
  await g.start();
  await g.solve(); await g.next();
  await g.toggle("p");
  await g.toggle("p");
  assert.equal(await page.run(() => document.getElementById("chal-opt-p").checked), false);
  assert.match((await g.finish()).result, /過關/);
  assert.equal((await g.saved()).stages["ops-1"].gold, false);
  await g.next();
  await g.finish();
  assert.equal((await g.saved()).stages["ops-1"].gold, true, "重打一場全程計時，要能補上金邊");
});

ui("放寬時間仍可拿金邊", {}, async (g, page) => {
  await g.toggle("r");
  await g.start();
  await page.tick(25000);
  assert.equal((await g.see()).verdict, null);
  await g.finish();
  assert.equal((await g.saved()).stages["ops-1"].gold, true);
});

// ---------- 雙擊 ----------
ui("雙擊選項：第二下不會答掉連續指令的下一段", { id: "ops-2" }, async (g, page) => {
  await g.start();
  while (!(await g.question()).chain) { await g.solve(); await g.next(); }
  const q = await g.question();
  assert.ok(q.steps.length >= 3);
  // 點「下一段的錯誤選項」所在的位置：第二下如果算數，就會扣愛心或多走一段
  const first = q.steps[0].a, done = () => g.see().then((s) => [s.hearts, s.term]);
  await page.tick(400);
  const at = await page.point(OPT, first);
  await page.clickAt(at, 1);
  const after = await done();
  // 選項的位置可能因為多了一行字而移動：第二下改點在下一段的選項上，確定真的有點到
  const second = await page.point(OPT, (q.steps[1].a + 1) % q.steps[1].opts.length);
  await page.tick(100);
  await page.clickAt(second, 1);
  assert.deepEqual(await done(), after, "選項剛出現就被點到，不該算作答");
  await page.tick(400);
  await page.clickAt(second, 2);
  assert.deepEqual(await done(), after, "雙擊的第二下，不該算作答");
  await page.clickAt(second, 1);
  assert.equal((await done())[0], 2, "正常點一下要算作答");
});

// 按「繼續」後按鈕消失、換成下一題，第二下會落在新畫面上。視窗高度不同，落點就不同：挑幾種高度，確定真的有落在選項上
ui("雙擊「繼續」：第二下落在下一題的選項上也不會作答", {}, async (g, page) => {
  let hits = 0;
  for (const height of [480, 520, 560, 600, 640]) {
    await page.resize(1280, height);
    await page.click(`.chal__stage[data-id="ops-1"]`);
    await g.start();
    for (let n = 0; n < 4; n++) {
      await g.solve();
      await page.tick(600);
      const at = await page.point(GO);
      await page.clickAt(at, 1);
      const before = await g.see();
      assert.equal(before.verdict, null, "第一下要換到下一題");
      if (!await page.run((p) => !!document.elementFromPoint(p.x, p.y)?.closest(".chal__opt"), at)) continue;
      hits++;
      await page.tick(400); // 過了「剛出現不算」的時間，只靠連點次數擋
      await page.clickAt(at, 2);
      assert.deepEqual(await g.see(), before, "雙擊的第二下不該作答");
    }
  }
  assert.ok(hits > 0, "第二下從來沒落在選項上，這個測試等於沒測");
});

ui("雙擊「看結果」不會直接重打；雙擊「開始挑戰」不會作答", {}, async (g, page) => {
  const at = await page.point(GO);
  await page.clickAt(at, 1);
  await page.clickAt(at, 2);
  assert.deepEqual([(await g.see()).verdict, (await g.see()).hearts], [null, 3]);
  for (;;) {
    await g.solve();
    const { go } = await g.see();
    await page.tick(600);
    if (go !== "看結果") { await page.click(GO); continue; }
    const end = await page.point(GO);
    await page.clickAt(end, 1);
    const before = await g.see();
    assert.match(before.result, /過關/);
    await page.clickAt(end, 2);
    return assert.deepEqual(await g.see(), before);
  }
});

ui("雙擊「繼續」：第二下落在下一題的勾選框上也不會切換", {}, async (g, page) => {
  await g.start();
  await g.solve();
  await page.tick(600);
  const go = await page.point(GO);
  await page.clickAt(go, 1);
  for (const [i, sel] of ["#chal-opt-p", "#chal-opt-r"].entries()) {
    // 點在勾選框本身、點在旁邊的文字，都要擋
    const box = await page.point(sel), label = await page.point(".chal__opts-row label", i);
    for (const at of [box, label]) {
      await page.clickAt(at, 1);
      assert.deepEqual(await g.checked(), [false, false], "題目剛出現就被點到，不該切換");
    }
    await page.tick(400);
    for (const at of [box, label]) {
      await page.clickAt(at, 2);
      assert.deepEqual(await g.checked(), [false, false], "雙擊的第二下不該切換");
    }
    await page.clickAt(label, 1);
    assert.equal((await g.checked())[i], true, "正常點一下文字要能切換");
    await page.press("Space", " "); // 焦點還在勾選框上：鍵盤不受防連點影響
    assert.deepEqual(await g.checked(), [false, false], "空白鍵要能切換回來");
  }
});

// ---------- 鍵盤 ----------
ui("鍵盤 1～4 作答（注音輸入法開著也可以）；任意鍵繼續；結果畫面只認 Enter", {}, async (g, page) => {
  const ZH = ["ㄅ", "ㄉ", "ˇ", "ˋ"];
  const total = stage("ops-1").length, used = new Set();
  await page.tick(600);
  await page.press("Enter");
  assert.ok((await g.see()).q, "開始畫面按 Enter 要能開始");
  for (let i = 0; i < total; i++) {
    const { a, q } = await g.question();
    used.add(a);
    await page.press(`Digit${a + 1}`, i % 2 ? ZH[a] : String(a + 1));
    let s = await g.see();
    assert.deepEqual([s.verdict, s.hearts], ["✓ 答對了", 3], q);
    await page.press("KeyA", "a");
    assert.equal((await g.see()).verdict, "✓ 答對了", "講解剛出現的 0.5 秒內，按鍵不該跳過");
    await page.tick(600);
    await page.press("Escape");
    await page.press("KeyA", "a", { repeat: true });
    assert.equal((await g.see()).verdict, "✓ 答對了", "Esc 與按住不放不算任意鍵");
    await page.press(...[["KeyA", "a"], ["Digit1", "ㄅ"], ["Enter"]][i % 3]);
    s = await g.see();
    assert.equal(s.verdict, null, "按任意鍵要繼續");
  }
  assert.ok(used.size >= 3, "這一關的正解位置太集中，驗不到各個數字鍵");
  assert.match((await g.see()).result, /過關/);
  await page.tick(600);
  await page.press("KeyA", "a");
  assert.match((await g.see()).result, /過關/, "結果畫面按一般鍵不該重打");
  await page.press("Enter");
  assert.ok((await g.see()).q, "結果畫面按 Enter 要重打");
});

ui("連按或按住 Enter：不會跳過講解，也不會連續作答", { id: "ops-2" }, async (g, page) => {
  await g.start();
  const { a } = await g.question();
  await page.tick(400);
  await page.run((n) => document.querySelectorAll(".chal__opt")[n].focus(), a);
  await page.press("Enter", "Enter", { repeat: true });
  assert.equal((await g.see()).verdict, null, "按住不放的重複觸發不該作答");
  await page.press("Enter");
  assert.equal((await g.see()).verdict, "✓ 答對了");
  await page.press("Enter");
  assert.equal((await g.see()).verdict, "✓ 答對了", "講解剛出現就連按 Enter，不該跳過");
  await page.tick(600);
  await page.press("Enter", "Enter", { repeat: true });
  assert.equal((await g.see()).verdict, "✓ 答對了", "按住不放不該跳過講解");
  await page.press("Enter");
  assert.equal((await g.see()).verdict, null, "正常按一下要繼續");
});

// ---------- 沒有角色素材（公開版） ----------
ui("沒有角色素材也能打完一關、存紀錄、蓋印記", MISS, async (g, page) => {
  const seen = await page.run(async () => ({ status: (await fetch("assets/game/monsters.json")).status, me: document.getElementById("me-cv").hidden, foe: document.getElementById("foe-cv").hidden, art: window.GameArt.has() }));
  assert.deepEqual(seen, { status: 404, me: true, foe: true, art: false }, "這個測試要在沒有素材的狀態下跑");
  await g.start();
  await g.solve(true); await g.next();
  assert.match((await g.finish()).result, /過關/);
  assert.match(await page.run(() => document.querySelector(".chal__res").textContent), /過關紀錄已存下/);
  const v = await g.saved();
  assert.deepEqual([Object.keys(v.stages), v.stamps], [["ops-1"], ["stage:ops"]]);
});
