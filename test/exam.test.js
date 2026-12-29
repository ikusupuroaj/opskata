// 模擬考試：抽題比例、邊考邊開（記憶體不夠時先騰出沒看過的、再批改定案最久沒回去的）、
// 考試中不能開練習、離開頁面不刪考題、交卷與時間到自動批改、個人模式才開放、後端重啟接著考。
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import net from "node:net";
import path from "node:path";
import fs from "node:fs/promises";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createApp, ownerOfToken, SECURITY } from "../server/app.js";
import { drawQuestions, summarize, DOMAIN_WEIGHTS, FULL_QUOTA, KINDS, _timing } from "../server/exam.js";
import { examRenameScript } from "../server/labenv.js";
_timing({ TICK_MS: 50, RETRY_MS: 50, GRADE_WAIT_MS: 20, GRADE_RETRY_MS: 200 }); // 待批改、暫停的重試縮短
import { makeFakeDriver } from "./fake-driver.js";
import { waitFor, sleep } from "./helpers.js";
import { launchChrome, NO_CHROME } from "./chrome.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const A = "a".repeat(32);
const policy = { idleMin: 30, maxRunMin: 120, deleteAfterStopMin: 480, leaveGraceSec: 0.05, restartGraceSec: 0, memReserveMb: 1000, sweepSec: 3600 };
// 都是 1 台 1G 的題目，五個領域都有：記憶體好算
const POOL = ["lfcs-dev-git", "lfcs-net-proxy", "lfcs-storage-lvm", "lfcs-users-acl", "lfcs-ops-packages", "lfcs-ops-schedule", "lfcs-net-timesync"];

// 假驅動：主機可用記憶體隨練習機數量減少，除了共用的 base（512 MB）外最多放得下 fit 台題目；批改時每一步都回報通過
const isBase = (name) => name.endsWith("-exam-base-base");
function driverFor(fit) {
  const d = makeFakeDriver();
  // 關機的練習機不佔記憶體（和真的主機一樣）
  d.hostMemAvailableMb = async () => 1000 + 512 + 1024 * fit - [...d.vms].filter(([, st]) => st === "Running").reduce((a, [n]) => a + (isBase(n) ? 512 : 1024), 0);
  d.shellOn = [];
  const shell = d.shell;
  d.shell = (name, ...rest) => (d.shellOn.push(name), shell(name, ...rest));
  d.onExec = (name, script) => {
    if (isBase(name)) return { code: 0, stdout: script.includes("PUBKEY") ? "PUBKEY ssh-ed25519 AAAAtest base\nHOSTNAME base\n" : "", stderr: "" };
    if (script.includes("# exam-hosts")) return { code: 0, stdout: "", stderr: "" }; // 改名腳本
    const labId = name.match(/^lpvm-[0-9a-f]{8}-(.+)-[^-]+$/)[1];
    const steps = JSON.parse(readFileSync(path.join(ROOT, "labs", labId, "lab.json"), "utf8")).steps;
    return { code: 0, stdout: steps.map((s) => `PASS ${s.id} ok`).join("\n") + "\n", stderr: "" };
  };
  return d;
}

async function boot({ fit = 2, enabled = true, minutes, tmp, pool = POOL } = {}) {
  tmp ||= await fs.mkdtemp(path.join(os.tmpdir(), "lp-exam-"));
  const driver = driverFor(fit);
  const app = createApp({ root: ROOT, driver, stateFile: path.join(tmp, "sessions.json"), policy, security: { ...SECURITY, ratePerMin: 1000, maxPerUser: 0, maxPerIp: 0 }, exam: { enabled, minutes } });
  const realList = app.exams.listLabs;
  app.exams.listLabs = async () => (await realList()).filter((l) => pool.includes(l.id));
  const { port } = await app.start({ port: 0, host: "127.0.0.1", sweep: false });
  const base = `http://127.0.0.1:${port}`;
  const call = async (p, method = "GET") => {
    const r = await fetch(base + p, { method, headers: { cookie: `lp_uid=${A}`, origin: base } });
    return { status: r.status, body: await r.json().catch(() => ({})) };
  };
  return { app, driver, call, tmp, ex: () => app.exams.exams.get(ownerOfToken(A)) };
}
const idle = (app) => waitFor(() => app.mgr.busy.size === 0 && app.mgr.reserved.size === 0, { timeoutMs: 5000 });
const settle = async (env) => {
  await waitFor(async () => {
    await env.app.exams.jobs.get(ownerOfToken(A))?.chain;
    return env.app.mgr.busy.size === 0 && env.app.exams.waiting === 0 && !env.app.exams.jobs.get(ownerOfToken(A))?.pending;
  }, { timeoutMs: 5000 });
  await idle(env.app);
};

test("抽題：題數對、不重複、每個領域至少 1 題，權重大的不少於權重小的", () => {
  const labs = Object.keys(DOMAIN_WEIGHTS).flatMap((d) => Array.from({ length: 9 }, (_, i) => ({ id: `${d}-${i}`, domain: d })));
  for (const n of [6, 17, 18, 19, 20]) {
    const q = drawQuestions(labs, n);
    assert.equal(q.length, n);
    assert.equal(new Set(q.map((x) => x.id)).size, n);
    const c = Object.fromEntries(Object.keys(DOMAIN_WEIGHTS).map((d) => [d, q.filter((x) => x.domain === d).length]));
    for (const d of Object.keys(DOMAIN_WEIGHTS)) assert.ok(c[d] >= 1, `${n} 題時 ${d} 至少 1 題`);
    assert.ok(c["維運部署"] >= c["使用者與群組"] && c["網路"] >= c["使用者與群組"]);
  }
  // 某領域題目不夠：不超過現有題數，總數照樣補滿
  const few = labs.filter((l) => l.domain !== "使用者與群組" || l.id.endsWith("-0"));
  const q = drawQuestions(few, 20);
  assert.equal(q.length, 20);
  assert.equal(q.filter((x) => x.domain === "使用者與群組").length, 1);
});

test("正式版：固定 21 題、各領域固定題數；前兩場都沒出的題目一定出，連續三場考到每一題，又不會變成兩份考卷輪流", () => {
  // 和真題庫一樣的各領域題數
  const sizes = { 維運部署: 9, 網路: 8, 儲存: 7, 基本指令: 6, 使用者與群組: 5 };
  const labs = Object.entries(sizes).flatMap(([d, n]) => Array.from({ length: n }, (_, i) => ({ id: `${d}-${i}`, domain: d })));
  assert.equal(KINDS.full.count(), 21);
  // 必考題一定排得下：每個領域 配額×2 ≥ 題庫題數
  for (const [d, n] of Object.entries(sizes)) assert.ok(FULL_QUOTA[d] * 2 >= n, d);
  const exams = [];
  for (let k = 0; k < 300; k++) {
    const recent = exams.slice(-2).reverse(); // [上一場, 上上場]
    const q = drawQuestions(labs, 21, Math.random, { quota: FULL_QUOTA, recent: recent.map((e) => e.map((x) => x.id)) });
    assert.equal(q.length, 21);
    assert.equal(new Set(q.map((x) => x.id)).size, 21);
    for (const [d, n] of Object.entries(FULL_QUOTA)) assert.equal(q.filter((x) => x.domain === d).length, n, `${d} ${n} 題`);
    exams.push(q);
  }
  // 任何連續 3 場都考到全部 35 題
  for (let k = 2; k < exams.length; k++) assert.equal(new Set(exams.slice(k - 2, k + 1).flat().map((x) => x.id)).size, 35, `第 ${k - 1}～${k + 1} 場`);
  // 不是固定兩份考卷：隔一場的考卷不會每次都一模一樣，題目組合有變化
  const key = (e) => e.map((x) => x.id).sort().join(",");
  const sameAsTwoAgo = exams.slice(2).filter((e, i) => key(e) === key(exams[i])).length;
  assert.ok(sameAsTwoAgo < 30, `和上上場完全相同的考卷 ${sameAsTwoAgo}／298 場`);
  assert.ok(new Set(exams.map(key)).size > 200, "考卷組合有變化");
  // 上一場剛出過的題目比較不容易再出（比重 1 對 3）
  let again = 0, slots = 0;
  for (let k = 1; k < exams.length; k++) {
    const last = new Set(exams[k - 1].map((x) => x.id));
    again += exams[k].filter((x) => last.has(x.id)).length;
    slots += 21;
  }
  assert.ok(again / slots < 0.5, `連續兩場重複的比例 ${(again / slots).toFixed(2)}`);
  // 比重 1 對 3：只有一場紀錄（沒有必考題）時，上一場出過的每題約 38% 會再出、沒出的約 77%（比重寫反或 1 對 1 都是 56%）
  const nine = Array.from({ length: 9 }, (_, i) => ({ id: `d-${i}`, domain: "維運部署" }));
  const prevIds = ["d-0", "d-1", "d-2", "d-3", "d-4"];
  let inPrev = 0, other = 0;
  for (let k = 0; k < 2000; k++) for (const x of drawQuestions(nine, 5, Math.random, { quota: { 維運部署: 5 }, recent: [prevIds] })) prevIds.includes(x.id) ? inPrev++ : other++;
  assert.ok(inPrev / 10000 < 0.47 && other / 8000 > 0.66, `上一場出過 ${(inPrev / 10000).toFixed(2)}、沒出過 ${(other / 8000).toFixed(2)}`);
});

test("考題主機的登入訊息換成考試版：不留練習模式的說明，告知回來要等開機", () => {
  const sc = examRenameScript("q05-node01", [{ ip: "10.0.0.5", alias: "q05-node01" }], "ssh-ed25519 AAAA test");
  assert.match(sc, /cat > \/etc\/motd/);
  assert.match(sc, /模擬考試：q05-node01/);
  assert.match(sc, /約 30 秒開機/);
  assert.doesNotMatch(sc, /按「驗證」|步驟與提示/);
});

test("總分：各題平均，沒作答 0 分，67% 及格", () => {
  const qs = [
    { domain: "網路", result: { passed: 3, total: 3 } },
    { domain: "網路", result: { passed: 1, total: 2 } },
    { domain: "儲存", result: { passed: 0, total: 3 } },
  ];
  const s = summarize(qs);
  assert.equal(s.percent, 50);
  assert.equal(s.pass, false);
  assert.equal(s.full, 1);
  assert.deepEqual(s.domains.map((d) => [d.domain, d.percent]), [["網路", 75], ["儲存", 0]]);
});

test("共用模式不開放模擬考試", async () => {
  const env = await boot({ enabled: false });
  try {
    const r = await env.call("/api/exam?kind=short", "POST");
    assert.equal(r.status, 403);
    assert.match(r.body.error, /個人模式/);
    assert.equal((await env.call("/api/exam")).body.enabled, false);
  } finally {
    await env.app.close();
  }
});

test("邊考邊開：記憶體只夠 2 台時，先刪沒看過的預建題，再把最久沒回去的關機保留（暫定分數、不定案）", async () => {
  const env = await boot({ fit: 2 });
  try {
    const r = await env.call("/api/exam?kind=short", "POST");
    assert.equal(r.status, 200);
    assert.equal(r.body.exam.questions.length, 6);
    await settle(env);
    let ex = env.ex();
    // 第 1 題建好，也預先建了第 2 題
    assert.ok(env.app.mgr.sessions[ex.questions[0].key] && env.app.mgr.sessions[ex.questions[1].key]);
    assert.equal(env.driver.vms.size, 3, "base＋第 1、2 題");
    // 考試中看不到題目名稱與領域，題目文字已填好隨機數字；主機換成考試用的名稱，接上 base 了
    const view = (await env.call("/api/exam")).body.exam;
    const v = view.questions[0];
    assert.equal(v.title, undefined);
    assert.equal(v.domain, undefined);
    assert.ok(v.text && !v.text.includes("{{"));
    assert.equal(v.env.state, "ready");
    assert.equal(v.host, "q01-node01");
    assert.ok(!/(?<![\w-])node01/.test(v.text), "題目文字裡的 node01 都換成 q01-node01");
    assert.equal(v.env.attached, true);
    assert.equal(view.questions[1].host, "q02-node01");
    assert.equal(view.base.ready, true);

    // 跳到第 3 題：刪掉沒看過的第 2 題（不定案），建第 3 題
    assert.equal((await env.call("/api/exam/goto?i=2", "POST")).status, 200);
    await settle(env);
    ex = env.ex();
    assert.ok(env.app.mgr.sessions[ex.questions[2].key]);
    assert.ok(!env.app.mgr.sessions[ex.questions[1].key]);
    assert.equal(ex.questions[1].final, false);
    assert.equal(ex.questions[0].final, false);

    // 跳到第 4 題：記憶體不夠，最久沒回去的第 1 題先批改（暫定）再關機保留，不定案、機器還在
    await env.call("/api/exam/goto?i=3", "POST");
    await settle(env);
    ex = env.ex();
    assert.equal(ex.questions[0].final, false);
    assert.equal(ex.questions[0].parked, true);
    assert.equal(ex.questions[0].prov.passed, ex.questions[0].prov.total, "關機前有暫定分數");
    assert.ok(env.app.mgr.sessions[ex.questions[0].key].stoppedAt, "第 1 題關機了，但機器還在");
    assert.ok(running(env, 3));
    assert.equal([...env.driver.vms.values()].filter((st) => st === "Running").length, 3, "開著的只有 base＋2 題");
    // 先關機完成才建新題目
    const calls = env.driver.calls;
    assert.ok(calls.indexOf(`stop ${env.app.mgr.sessions[ex.questions[0].key].vms[0]}`) < calls.findIndex((c) => c.startsWith("launch") && c.includes(ex.questions[3].labId)));
    assert.equal((await env.call("/api/exam")).body.exam.questions[0].parked, true, "畫面看得到「已關機保留」");
    // 只能重建目前這一題
    assert.equal((await env.call("/api/exam/rebuild?i=0", "POST")).status, 400);

    // 交卷：還開著的題目批改，關機保留、沒再回去的用暫定分數（不開機），沒看過的 0 分，練習機全刪
    const mark = env.driver.calls.length;
    assert.equal((await env.call("/api/exam/submit", "POST")).status, 200);
    await waitFor(() => env.ex().state === "finished", { timeoutMs: 5000 });
    await idle(env.app);
    ex = env.ex();
    assert.ok(!env.driver.calls.slice(mark).some((c) => c.startsWith("start ")), "暫定分數的題目不用開機批改");
    assert.equal(env.driver.vms.size, 0);
    assert.deepEqual(ex.questions.map((q) => q.result.passed === q.result.total), [true, false, true, true, false, false]);
    assert.equal(ex.questions[1].result.note, "沒有作答");
    const done = (await env.call("/api/exam")).body.exam;
    assert.equal(done.summary.percent, 50);
    assert.equal(done.summary.pass, false);
    assert.ok(done.questions[0].title && done.questions[0].domain, "交卷後才顯示題目名稱與領域");
  } finally {
    await env.app.close();
  }
});

test("考試中：不能開練習；舊練習分頁送的「離開」不會刪考題；沒有頁面連著也不自動刪", async () => {
  const env = await boot({ fit: 3 });
  try {
    await env.call("/api/exam?kind=short", "POST");
    await settle(env);
    const q = env.ex().questions[0];
    const other = POOL.find((id) => !env.ex().questions.some((x) => x.labId === id));
    assert.equal((await env.call(`/api/labs/${other}/env`, "POST")).status, 409);
    assert.equal((await env.call(`/api/labs/${q.labId}/leave`, "POST")).status, 202);
    assert.equal((await env.call(`/api/labs/${q.labId}/env`, "DELETE")).status, 202);
    assert.equal((await env.call(`/api/labs/${q.labId}/verify`, "POST")).status, 409);
    // 離開頁面的倒數（測試設 0.05 秒）
    env.app.mgr.scheduleLeave(q.key);
    await new Promise((r) => setTimeout(r, 150));
    assert.ok(env.app.mgr.sessions[q.key], "考題的練習機還在");
    // 已經在考：不能再開一場
    assert.equal((await env.call("/api/exam?kind=full", "POST")).status, 409);
    // 放棄：全部刪掉、不留成績
    assert.equal((await env.call("/api/exam", "DELETE")).status, 200);
    await waitFor(() => env.driver.vms.size === 0, { timeoutMs: 5000 });
    assert.equal((await env.call("/api/exam")).body.exam, null);
    // 放棄後可以開練習
    assert.equal((await env.call(`/api/labs/${other}/env`, "POST")).status, 202);
    await idle(env.app);
  } finally {
    await env.app.close();
  }
});

test("開考前有練習開著：先問，確認後結束練習再開考", async () => {
  const env = await boot({ fit: 3 });
  try {
    assert.equal((await env.call(`/api/labs/${POOL[0]}/env`, "POST")).status, 202);
    await idle(env.app);
    const r = await env.call("/api/exam?kind=short", "POST");
    assert.equal(r.status, 409);
    assert.equal(r.body.conflict.mine, true);
    assert.equal((await env.call("/api/exam?kind=short&replace=1", "POST")).status, 200);
    await settle(env);
    assert.equal(env.ex().state, "active");
    assert.ok(env.ex().questions.every((q) => q.labId !== POOL[0] || q.built || !q.visitedAt));
  } finally {
    await env.app.close();
  }
});

test("時間到自動交卷；後端重啟後接著計時", async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "lp-exam-"));
  let env = await boot({ fit: 3, tmp });
  try {
    await env.call("/api/exam?kind=short", "POST");
    await settle(env);
    assert.equal(env.ex().endsAt - env.ex().startedAt, 40 * 60000, "短版 40 分鐘");
    // 題目都建好了才把截止時間改到 1 秒後（一開始就只給 1 秒，電腦忙時會還沒重啟就先考完）
    const endsAt = (env.ex().endsAt = Date.now() + 1000);
    assert.equal(env.ex().state, "active");
    await env.app.exams.save();
    await env.app.close(); // 時間到之前關掉後端
    env = await boot({ fit: 3, tmp });
    env.driver.vms.clear(); // 新的假驅動：重啟前的練習機不在了 → 那些題目以 0 分計
    assert.equal(env.ex().endsAt, endsAt, "重啟後時間照原本的算，不重新計時");
    await waitFor(() => env.ex()?.state === "finished", { timeoutMs: 5000 });
    assert.equal(env.ex().reason, "時間到");
    assert.match(env.ex().questions[0].result.note, /已不存在|批改一直失敗/);
  } finally {
    await env.app.close();
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

test("終端機：一律連到共用的 base，考題不能從練習頁的網址連；打字算所有考題都有在用", async () => {
  const env = await boot({ fit: 3 });
  try {
    await env.call("/api/exam?kind=short", "POST");
    await settle(env);
    const port = env.app.server.address().port;
    const up = (p) =>
      new Promise((resolve) => {
        const s = net.connect(port, "127.0.0.1", () =>
          s.write(`GET ${p} HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nOrigin: http://127.0.0.1:${port}\r\nCookie: lp_uid=${A}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n`),
        );
        let buf = "";
        s.on("data", (d) => {
          buf += d;
          if (buf.includes("\r\n\r\n")) s.destroy();
        });
        s.on("close", () => resolve(buf.split("\r\n")[0]));
      });
    assert.match(await up("/api/exam/terminal"), / 101 /);
    assert.match(await up("/api/exam/terminal?i=99"), / 101 /, "題號不影響：都是 base");
    assert.ok(env.driver.shellOn.length >= 1 && env.driver.shellOn.every(isBase), "終端機開在 base 上");
    assert.match(await up(`/api/labs/${env.ex().questions[0].labId}/terminal`), / 409 /);
    // base 的名稱表有已接上的題目主機，題目主機改了名稱、放了 base 的公鑰
    const ex = env.ex();
    const baseScripts = env.driver.scripts.filter(([n]) => isBase(n)).map(([, sc]) => sc);
    assert.ok(baseScripts.some((sc) => sc.includes("q01-node01") && sc.includes("q02-node01")));
    const q1 = env.driver.scripts.filter(([n, sc]) => n.includes(ex.questions[0].labId) && sc.includes("# exam-hosts")).map(([, sc]) => sc);
    assert.ok(q1.some((sc) => sc.includes("hostnamectl set-hostname") && sc.includes("q01-node01") && sc.includes("AAAAtest")));
    // 打字：base 和每一題的最後使用時間都更新
    for (const k of [ex.baseKey, ...ex.questions.filter((q) => env.app.mgr.sessions[q.key]).map((q) => q.key)]) env.app.mgr.sessions[k].lastActivity = 0;
    env.app.exams.touch(ownerOfToken(A));
    for (const k of [ex.baseKey, ...ex.questions.filter((q) => env.app.mgr.sessions[q.key]).map((q) => q.key)]) assert.ok(env.app.mgr.sessions[k].lastActivity > 0, k);
  } finally {
    await env.app.close();
  }
});


const qs = (env) => env.ex().questions;
const running = (env, i) => env.app.mgr.sessions[qs(env)[i].key]?.stoppedAt === null;

test("兩題都要用練習網段：閒置關機的那一題回去時，先把佔網段的另一題關機保留，再開回來", async () => {
  const env = await boot({ fit: 3, pool: ["lfcs-net-bonding", "lfcs-net-addressing"] });
  try {
    await env.call("/api/exam?kind=short", "POST");
    await settle(env);
    assert.equal(qs(env).length, 2);
    assert.ok(running(env, 0));
    assert.ok(!env.app.mgr.sessions[qs(env)[1].key], "網段被第 1 題佔著，不預先建第 2 題");
    await env.app.mgr.halt(qs(env)[0].key, "閒置超過 30 分鐘，已自動關機");
    await env.call("/api/exam/goto?i=1", "POST");
    await settle(env);
    assert.ok(running(env, 1), "第 1 題關機了不佔網段，第 2 題建得起來");
    assert.equal(qs(env)[0].final, false);
    await env.call("/api/exam/goto?i=0", "POST");
    await settle(env);
    assert.ok(running(env, 0), "第 1 題開回來了");
    assert.equal(qs(env)[1].final, false, "佔網段的第 2 題沒有定案");
    assert.ok(!running(env, 1) && qs(env)[1].parked, "第 2 題關機保留、讓出網段");
    await env.call("/api/exam/submit", "POST");
    await waitFor(() => env.ex().state === "finished", { timeoutMs: 5000 });
    assert.equal(qs(env)[0].result.passed, qs(env)[0].result.total, "第 1 題正常批改，不是 0 分");
  } finally {
    await env.app.close();
  }
});

test("正在做的這一題被閒置關機：頁面查詢時自動開回來", async () => {
  const env = await boot({ fit: 3 });
  try {
    await env.call("/api/exam?kind=short", "POST");
    await settle(env);
    await env.app.mgr.halt(qs(env)[0].key, "閒置超過 30 分鐘，已自動關機");
    assert.ok(!running(env, 0));
    await env.call("/api/exam");
    await settle(env);
    assert.ok(running(env, 0));
    assert.equal(qs(env)[0].attached, true, "開回來後重新接上 base（位址可能變了）");
    // base 被閒置關機：查詢時也開回來
    await env.app.mgr.halt(env.ex().baseKey, "閒置超過 30 分鐘，已自動關機");
    await env.call("/api/exam");
    await settle(env);
    assert.equal(env.app.mgr.sessions[env.ex().baseKey].stoppedAt, null);
    // 重建 base：換新的 base，每一題重新放金鑰、重新接上
    const before = env.driver.scripts.length;
    assert.equal((await env.call("/api/exam/rebuild?i=base", "POST")).status, 200);
    await settle(env);
    assert.ok(env.ex().basePub);
    assert.equal(qs(env)[0].attached, true);
    assert.ok(env.driver.scripts.slice(before).some(([n, sc]) => n.includes(qs(env)[0].labId) && sc.includes("# exam-hosts")));
  } finally {
    await env.app.close();
  }
});

test("騰記憶體只挑開著的題目：已關機的題目不會被白白定案", async () => {
  const env = await boot({ fit: 2 });
  try {
    await env.call("/api/exam?kind=short", "POST");
    await settle(env);
    await env.app.mgr.halt(qs(env)[0].key, "閒置超過 30 分鐘，已自動關機");
    await env.call("/api/exam/goto?i=2", "POST");
    await settle(env);
    await env.call("/api/exam/goto?i=3", "POST");
    await settle(env);
    assert.equal(qs(env)[0].final, false, "關機的第 1 題不被挑");
    assert.ok(qs(env)[2].final || qs(env)[1].final === false);
    assert.ok(running(env, 3));
  } finally {
    await env.app.close();
  }
});

test("歷史成績：只記交卷的正式版、保留最近 3 場（含每一步對錯）；短版與放棄的不記；可以刪單筆", async () => {
  const env = await boot({ fit: 3 });
  const gone = () => waitFor(() => !env.app.exams.cleaning.size && env.driver.vms.size === 0, { timeoutMs: 5000 });
  const run = async (kind, end) => {
    assert.equal((await env.call(`/api/exam?kind=${kind}`, "POST")).status, 200);
    await settle(env);
    const ids = qs(env).map((q) => q.labId);
    if (end === "submit") {
      await env.call("/api/exam/submit", "POST");
      await waitFor(() => env.ex().state === "finished", { timeoutMs: 5000 });
      await env.call("/api/exam", "DELETE");
    } else await env.call("/api/exam", "DELETE");
    await gone();
    return ids;
  };
  try {
    const hist = async () => (await env.call("/api/exam")).body.history;
    assert.deepEqual(await hist(), []);
    const first = await run("full", "submit");
    let h = await hist();
    assert.equal(h.length, 1);
    assert.equal(h[0].kind, "full");
    assert.deepEqual(h[0].questions.map((q) => q.labId), first);
    assert.ok(h[0].summary && typeof h[0].summary.percent === "number");
    const q0 = h[0].questions[0];
    assert.ok(q0.steps.length > 0 && q0.steps.every((st) => st.id && st.title && typeof st.pass === "boolean"), "每一步都有標題與對錯");
    await run("short", "submit");
    await run("full", "abandon");
    assert.equal((await hist()).length, 1, "短版、放棄的不記");
    const seen = [];
    for (let k = 0; k < 3; k++) seen.push(await run("full", "submit"));
    h = await hist();
    assert.equal(h.length, 3, "只留最近 3 場");
    assert.deepEqual(h.map((e) => e.questions.map((q) => q.labId)), [seen[2], seen[1], seen[0]], "新的在前");
    // 寫進檔案
    const file = JSON.parse(await fs.readFile(path.join(env.tmp, "exams-history.json"), "utf8"));
    assert.equal(file[ownerOfToken(A)].exams.length, 3);
    // 刪除單筆：刪中間那一場，剩下的順序不變、檔案跟著改；找不到的回 404
    const mid = h[1].startedAt;
    const del = await env.call(`/api/exam/history?at=${mid}`, "DELETE");
    assert.equal(del.status, 200);
    assert.deepEqual(del.body.history.map((e) => e.questions.map((q) => q.labId)), [seen[2], seen[0]]);
    assert.equal((await env.call(`/api/exam/history?at=${mid}`, "DELETE")).status, 404);
    const file2 = JSON.parse(await fs.readFile(path.join(env.tmp, "exams-history.json"), "utf8"));
    assert.equal(file2[ownerOfToken(A)].exams.length, 2);
    // 考試中頁面不帶歷史成績（每 2 秒查一次），也不能刪
    assert.equal((await env.call("/api/exam?kind=full", "POST")).status, 200);
    assert.deepEqual(await hist(), []);
    assert.equal((await env.call(`/api/exam/history?at=${h[0].startedAt}`, "DELETE")).status, 409);
    await env.call("/api/exam", "DELETE");
    await gone();
    // 紀錄格式不對（手動改壞、寫到一半）的那幾筆略過：照樣能開考，入口頁只列格式對的
    env.app.exams.history[ownerOfToken(A)].exams.unshift({ at: 1 }, { questions: [{ labId: "x" }] });
    assert.equal((await hist()).length, 2);
    assert.equal((await env.call("/api/exam?kind=full", "POST")).status, 200);
    await settle(env);
  } finally {
    await env.app.close();
  }
});

test("只能重建目前這一題；放棄後刪完機器前不能開新的一場", async () => {
  const env = await boot({ fit: 3 });
  try {
    await env.call("/api/exam?kind=short", "POST");
    await settle(env);
    assert.equal((await env.call("/api/exam/rebuild?i=3", "POST")).status, 400);
    assert.equal((await env.call("/api/exam/rebuild?i=0", "POST")).status, 200);
    await settle(env);
    assert.ok(running(env, 0));
    assert.equal((await env.call("/api/exam", "DELETE")).status, 200);
    const again = await env.call("/api/exam?kind=short", "POST");
    assert.equal(again.status, 409);
    assert.match(again.body.error, /刪除中/);
    await waitFor(() => !env.app.exams.cleaning.size && env.driver.vms.size === 0, { timeoutMs: 5000 });
    assert.equal((await env.call("/api/exam?kind=short", "POST")).status, 200);
    await settle(env);
  } finally {
    await env.app.close();
  }
});

test("交卷時切斷開著的考試終端機；考試中練習頁查不到考題狀態", async () => {
  const env = await boot({ fit: 3 });
  try {
    await env.call("/api/exam?kind=short", "POST");
    await settle(env);
    assert.equal((await env.call(`/api/labs/${qs(env)[0].labId}/env`)).status, 409);
    const port = env.app.server.address().port;
    const sock = net.connect(port, "127.0.0.1");
    let closed = false;
    sock.on("close", () => (closed = true));
    sock.on("error", () => {});
    sock.resume(); // 讀走收到的資料，連線關閉時才收得到 close
    await new Promise((r) => sock.once("connect", r));
    sock.write(`GET /api/exam/terminal HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nOrigin: http://127.0.0.1:${port}\r\nCookie: lp_uid=${A}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n`);
    await waitFor(() => env.app.exams.sockets.get(ownerOfToken(A))?.size === 1);
    await env.call("/api/exam/submit", "POST");
    await waitFor(() => closed, { msg: "交卷後終端機沒有被切斷" });
    await waitFor(() => env.ex().state === "finished", { timeoutMs: 5000 });
  } finally {
    await env.app.close();
  }
});

test("共用 base：重建 base 時不會為了騰記憶體把正在作答的題目定案；騰掉的題目馬上從 base 的名稱表拿掉", async () => {
  const env = await boot({ fit: 2 });
  try {
    await env.call("/api/exam?kind=short", "POST");
    await settle(env);
    // 跳到第 3 題：沒看過的第 2 題被刪，base 的名稱表馬上拿掉 q02-…
    const before = env.driver.scripts.length;
    await env.call("/api/exam/goto?i=2", "POST");
    await settle(env);
    const baseWrites = env.driver.scripts.slice(before).filter(([n]) => isBase(n)).map(([, sc]) => sc);
    assert.ok(baseWrites.some((sc) => !sc.includes("q02-node01") && sc.includes("q01-node01")), "刪第 2 題後 base 的名稱表先拿掉它");
    assert.ok(!("q02-node01" in env.ex().hosts));
    // 記憶體只剩 base＋2 題：重建 base 時，可騰的只有第 1 題（看過、較舊），不會動目前的第 3 題
    assert.equal((await env.call("/api/exam/rebuild?i=base", "POST")).status, 200);
    await settle(env);
    assert.equal(qs(env)[2].final, false, "正在作答的第 3 題沒被定案");
    assert.ok(running(env, 2));
    assert.ok(env.ex().basePub);
  } finally {
    await env.app.close();
  }
});


test("關機保留的題目：回去時先騰別題再開機、暫定分數作廢，交卷時重新批改", async () => {
  const env = await boot({ fit: 2 });
  try {
    await env.call("/api/exam?kind=short", "POST");
    await settle(env);
    await env.call("/api/exam/goto?i=2", "POST");
    await settle(env);
    await env.call("/api/exam/goto?i=3", "POST");
    await settle(env);
    assert.ok(qs(env)[0].parked && qs(env)[0].prov);
    // 回第 1 題：記憶體只放得下 2 題，先把最久沒回去的第 3 題關機保留，再開第 1 題
    await env.call("/api/exam/goto?i=0", "POST");
    await settle(env);
    assert.ok(running(env, 0), "第 1 題開回來了");
    assert.equal(qs(env)[0].parked, false);
    assert.equal(qs(env)[0].prov, null, "開回來就可能再改：暫定分數作廢");
    assert.equal(qs(env)[0].attached, true, "開回來後重新接上 base");
    assert.ok(qs(env)[2].parked && !running(env, 2), "騰出最久沒回去的第 3 題");
    assert.equal([...env.driver.vms.values()].filter((st) => st === "Running").length, 3);
    // 考生回到第 1 題後改壞了一步：交卷時重新批改，不用舊的暫定分數
    const step = JSON.parse(readFileSync(path.join(ROOT, "labs", qs(env)[0].labId, "lab.json"), "utf8")).steps[0].id;
    const exec = env.driver.onExec;
    env.driver.onExec = (name, script) => {
      const r = exec(name, script);
      return name.includes(qs(env)[0].labId) && r.stdout.includes("PASS") ? { ...r, stdout: r.stdout.replace(`PASS ${step} ok`, `FAIL ${step} 這一步被改壞了`) } : r;
    };
    await env.call("/api/exam/submit", "POST");
    await waitFor(() => env.ex().state === "finished", { timeoutMs: 5000 });
    await idle(env.app);
    assert.equal(qs(env)[0].result.passed, qs(env)[0].result.total - 1, "第 1 題重新批改");
    assert.equal(env.driver.vms.size, 0);
    // 成績頁：每一步的對錯與原因、題目原文（填好數字）
    const v = (await env.call("/api/exam")).body.exam.questions[0];
    assert.equal(v.steps.length, qs(env)[0].steps);
    const bad = v.steps.find((x) => x.id === step);
    assert.equal(bad.pass, false);
    assert.equal(bad.msg, "這一步被改壞了");
    assert.ok(v.steps.filter((x) => x.id !== step).every((x) => x.pass === true));
    assert.ok(v.text && !v.text.includes("{{"));
    assert.ok(v.steps.every((x) => !x.title.includes("{{")));
    const unseen = (await env.call("/api/exam")).body.exam.questions[5];
    assert.ok(unseen.steps.length && unseen.steps.every((x) => x.pass === null), "沒看過的題目也列出步驟，標成沒有結果");
  } finally {
    await env.app.close();
  }
});

test("主機硬碟快不夠時：騰空間退回「批改定案後刪除」", async () => {
  const env = await boot({ fit: 2 });
  try {
    env.driver.diskMb = 15000; // 建得起來，但不到關機保留要留的 20 GB
    await env.call("/api/exam?kind=short", "POST");
    await settle(env);
    await env.call("/api/exam/goto?i=2", "POST");
    await settle(env);
    await env.call("/api/exam/goto?i=3", "POST");
    await settle(env);
    assert.equal(qs(env)[0].final, true);
    assert.ok(!env.app.mgr.sessions[qs(env)[0].key]);
  } finally {
    await env.app.close();
  }
});

test("換題時取消用不到的建立；交卷時不等還在建立的題目，記 0 分並在之後刪除", async () => {
  const env = await boot({ fit: 5 });
  try {
    await env.call("/api/exam?kind=short", "POST");
    await settle(env);
    // 之後的建立都卡在初始設定（模擬開機很慢）
    let release;
    const gate = new Promise((r) => (release = r));
    env.driver.waitCloudInit = async () => (await gate, { code: 0, stdout: "status: done", stderr: "" });
    await env.call("/api/exam/goto?i=3", "POST"); // 第 4 題開始建
    await waitFor(() => env.app.mgr.reserved.has(qs(env)[3].key));
    await env.call("/api/exam/goto?i=1", "POST"); // 跳走：第 4 題不是這一題、也不是下一題 → 取消
    assert.ok(env.app.mgr.cancels.has(qs(env)[3].key));
    release();
    await settle(env);
    assert.ok(!env.app.mgr.sessions[qs(env)[3].key], "第 4 題被取消、機器刪掉了");
    assert.equal(qs(env)[3].built, false);
    // 交卷時第 5 題還在建：不等它
    let release2;
    const gate2 = new Promise((r) => (release2 = r));
    env.driver.waitCloudInit = async () => (await gate2, { code: 0, stdout: "status: done", stderr: "" });
    await env.call("/api/exam/goto?i=4", "POST");
    await waitFor(() => env.app.mgr.reserved.has(qs(env)[4].key));
    await env.call("/api/exam/submit", "POST");
    await waitFor(() => env.ex().state === "finished", { timeoutMs: 3000 });
    assert.equal(qs(env)[4].result.passed, 0);
    assert.match(qs(env)[4].result.note, /還沒開好/);
    release2();
    await idle(env.app);
    await waitFor(() => env.driver.vms.size === 0, { timeoutMs: 3000 });
  } finally {
    await env.app.close();
  }
});

test("取消建立：沒生效前回到那一題會撤回；留下的取消登記不影響下一次同名建立", async () => {
  const env = await boot({ fit: 5 });
  try {
    await env.call("/api/exam?kind=short", "POST");
    await settle(env);
    let release;
    const gate = new Promise((r) => (release = r));
    let held = false; // 建立流程真的停在「等初始設定」了：太早取消，會在前面的步驟就生效
    env.driver.waitCloudInit = async () => ((held = true), await gate, { code: 0, stdout: "status: done", stderr: "" });
    await env.call("/api/exam/goto?i=3", "POST");
    await waitFor(() => held);
    assert.ok(env.app.mgr.reserved.has(qs(env)[3].key));
    await env.call("/api/exam/goto?i=1", "POST");
    assert.ok(env.app.mgr.cancels.has(qs(env)[3].key));
    await env.call("/api/exam/goto?i=3", "POST"); // 馬上回來：撤回
    assert.ok(!env.app.mgr.cancels.has(qs(env)[3].key));
    release();
    await settle(env);
    assert.ok(running(env, 3), "第 4 題照常建好");
    // 殘留的取消登記（例如建立剛好照一般錯誤失敗）：下一次建立不受影響。直接呼叫建立：從考試頁換題會先撤回登記，測不到
    const { mgr, exams } = env.app;
    const { key, labId } = qs(env)[3];
    exams.stop(); // 停掉背景排程，不然它會搶先補建這一題
    await mgr.destroy(key);
    assert.ok(!running(env, 3), "先刪掉，下面才是新的一次建立");
    mgr.cancels.add(key);
    const lab = await exams.loadLab(labId, { owner: ownerOfToken(A), ip: "127.0.0.1" });
    assert.equal(lab.key, key);
    assert.equal((await mgr.create(lab, { random: true })).ok, true);
    await idle(env.app);
    assert.ok(running(env, 3), "新的一次建立不會一開始就被取消");
  } finally {
    await env.app.close();
  }
});

test("取消建立：還沒建到的機器回「不存在」算刪除成功，不留建一半的紀錄", async () => {
  const env = await boot({ fit: 5 });
  try {
    const mgr = env.app.mgr;
    const lab = await env.app.exams.loadLab("lfcs-net-nat", { owner: ownerOfToken(A), ip: "127.0.0.1" });
    const realRemove = env.driver.remove;
    env.driver.remove = async (name) => (env.driver.vms.has(name) ? realRemove(name) : { code: 2, stdout: "", stderr: `delete failed: instance "${name}" does not exist` });
    let release;
    const gate = new Promise((r) => (release = r));
    const realLaunch = env.driver.launch;
    env.driver.launch = async (name, opts) => (await gate, realLaunch(name, opts));
    assert.equal((await mgr.create(lab, { random: true })).ok, true);
    await waitFor(() => env.driver.calls.length >= 0 && mgr.sessions[lab.key]);
    assert.equal(mgr.cancelBuild(lab.key), true);
    release();
    await idle(env.app);
    assert.ok(!mgr.sessions[lab.key], "沒有留下建一半的紀錄");
    assert.equal(env.driver.vms.size, 0);
  } finally {
    await env.app.close();
  }
});

test("連終端機的途中剛好交卷：不能再開出終端機", async () => {
  const env = await boot({ fit: 2 });
  try {
    await env.call("/api/exam?kind=short", "POST");
    await settle(env);
    const { port } = env.app.server.address(), real = env.app.mgr.refresh.bind(env.app.mgr);
    let go;
    env.app.mgr.refresh = async (k) => { const st = await real(k); await new Promise((r) => (go = r)); return st; }; // 停在查狀態那一步
    const s = net.connect(port, "127.0.0.1");
    s.on("error", () => {});
    let got = "";
    s.on("data", (d) => (got += d));
    s.write(`GET /api/exam/terminal HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nOrigin: http://127.0.0.1:${port}\r\nCookie: lp_uid=${A}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n`);
    await waitFor(() => go);
    const cont = go;
    env.app.mgr.refresh = real;
    env.ex().state = "grading"; // 這一瞬間交卷了
    cont();
    await waitFor(() => got);
    assert.match(got, / 409 /);
    assert.equal(env.driver.shells, 0);
    s.destroy();
    env.ex().state = "active";
  } finally {
    await env.app.close();
  }
});

test("真的瀏覽器：考試終端機重新整理會接回；被另一個分頁接手後不會每 2 秒搶回來", { skip: NO_CHROME, timeout: 60000 }, async () => {
  const env = await boot({ fit: 2 });
  const port = env.app.server.address().port, url = `http://127.0.0.1:${port}/exam.html`;
  const chrome = await launchChrome();
  try {
    await chrome.withPage({}, async (p) => {
      const up = () => typeof socket !== "undefined" && socket?.readyState === 1;
      await p.goto(url);
      await p.run(() => fetch("/api/exam?kind=short", { method: "POST" }).then((r) => r.status));
      await p.goto(url);
      await p.wait(up, "考試終端機沒連上");
      await waitFor(() => env.driver.shells >= 1);
      const n = env.driver.shells;
      await p.goto(url);
      await p.wait(up, "重新整理後沒連上");
      assert.equal(env.driver.shells, n, "重新整理開出了新的終端機");
      assert.equal(await p.run(() => { replaying = true; connectTerminal(); return replaying; }), false, "上一條連線補送到一半斷線，新連線會打不了字");
      await p.wait(up, "重連後沒連上");
      await sleep(300);
      const typed = env.driver.typed;
      await p.run(() => term.input("k"));
      await waitFor(() => env.driver.typed === `${typed}k`, { msg: "接回後打字沒反應" });
      // 另一個分頁用同一個代號連進來（複製分頁會複製代號）
      await p.run(() => { window.lost = false; window.other = new WebSocket(socket.url); other.onclose = () => (window.lost = true); });
      await p.wait(() => !document.getElementById("btn-reconnect").hidden, "被接手的分頁沒有顯示重新連線");
      await sleep(4500); // 頁面每 2 秒查一次狀態
      assert.equal(await p.run(() => window.lost), false, "舊分頁又把終端機搶回去");
    });
  } finally {
    await chrome.close();
    await env.app.close();
  }
});
