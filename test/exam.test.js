// 模擬考：抽題比例、邊考邊開（記憶體不夠時先騰出沒看過的、再批改定案最久沒回去的）、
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
import { drawQuestions, summarize, DOMAIN_WEIGHTS, _timing } from "../server/exam.js";
_timing({ TICK_MS: 50, RETRY_MS: 50, GRADE_WAIT_MS: 20, GRADE_RETRY_MS: 200 }); // 待批改、暫停的重試縮短
import { makeFakeDriver } from "./fake-driver.js";
import { waitFor } from "./helpers.js";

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

test("共用模式不開放模擬考", async () => {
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

test("邊考邊開：記憶體只夠 2 台時，先刪沒看過的預建題，再把最久沒回去的批改定案", async () => {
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

    // 跳到第 4 題：記憶體不夠，最久沒回去的第 1 題先批改定案再刪
    await env.call("/api/exam/goto?i=3", "POST");
    await settle(env);
    ex = env.ex();
    assert.equal(ex.questions[0].final, true);
    assert.equal(ex.questions[0].result.passed, ex.questions[0].result.total);
    assert.ok(!env.app.mgr.sessions[ex.questions[0].key]);
    assert.ok(env.app.mgr.sessions[ex.questions[3].key]);
    assert.ok(env.driver.vms.size <= 3);
    // 只能重建目前這一題
    assert.equal((await env.call("/api/exam/rebuild?i=0", "POST")).status, 400);

    // 交卷：還開著的題目批改，沒看過的 0 分，練習機全刪
    assert.equal((await env.call("/api/exam/submit", "POST")).status, 200);
    await waitFor(() => env.ex().state === "finished", { timeoutMs: 5000 });
    await idle(env.app);
    ex = env.ex();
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
  let env = await boot({ fit: 3, tmp, minutes: { short: 0.02 } }); // 1.2 秒
  await env.call("/api/exam?kind=short", "POST");
  await settle(env);
  const endsAt = env.ex().endsAt;
  await env.app.close(); // 時間到之前關掉後端
  env = await boot({ fit: 3, tmp, minutes: { short: 0.02 } });
  try {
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

test("兩題都要用練習網段：閒置關機的那一題回去時，先把佔網段的另一題批改定案，再開回來", async () => {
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
    assert.equal(qs(env)[1].final, true, "佔網段的第 2 題先批改定案");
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
