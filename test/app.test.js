// 網頁伺服器的故障演練：各種怪網址、壞連線、驅動出錯，服務都不能停。
import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import fs from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { createApp, ownerOfToken } from "../server/app.js";
import { makeFakeDriver } from "./fake-driver.js";
import { waitFor, sleep, session } from "./helpers.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const LAB = "lfcs-users-accounts";
// 測試用的瀏覽器憑證：所有請求都帶它，等於同一個人
const TOKEN = "0123456789abcdef0123456789abcdef";
const OWNER = ownerOfToken(TOKEN);
const KEY = `${OWNER}-${LAB}`; // 後端以「這個人的這一題」記錄練習機
const VM = `lpvm-${OWNER}-${LAB}-main`; // lab.json 的 vms[0].name
const fetch = (u, o = {}) => globalThis.fetch(u, { ...o, headers: { cookie: `lp_uid=${TOKEN}`, ...(o.headers || {}) } });
const policy = { idleMin: 30, maxRunMin: 120, deleteAfterStopMin: 480, leaveGraceSec: 600, memReserveMb: 1000, sweepSec: 3600 };

let app, base, port, driver, tmp;
const unhandled = [];
const onUnhandled = (e) => unhandled.push(e);

before(async () => {
  process.on("unhandledRejection", onUnhandled);
  tmp = await fs.mkdtemp(path.join(os.tmpdir(), "lp-app-"));
  driver = makeFakeDriver();
  app = createApp({ root: ROOT, driver, stateFile: path.join(tmp, "sessions.json"), policy });
  ({ port } = await app.start({ port: 0, host: "127.0.0.1", sweep: false }));
  base = `http://127.0.0.1:${port}`;
});
after(async () => {
  await sleep(50); // 讓晚到的錯誤有機會出現
  assert.deepEqual(unhandled, [], "不應有漏網的非同步錯誤");
  await app.close();
  process.off("unhandledRejection", onUnhandled);
  await fs.rm(tmp, { recursive: true, force: true });
});
// 每個測試從乾淨狀態開始，彼此不相依
beforeEach(async () => {
  // 上一個測試的背景動作（例如故意失敗的刪除）還沒收尾時，它結束時會清掉「處理中」，干擾這個測試
  await waitFor(() => app.mgr.busy.size === 0, { msg: "上一個測試的背景動作沒有結束" });
  driver.vms.clear();
  driver.fail = {};
  driver.shellMode = "ok";
  driver.listDelayMs = 0;
  for (const k of Object.keys(app.mgr.sessions)) delete app.mgr.sessions[k];
  app.mgr.busy.clear();
  app.mgr.live.clear();
  app.mgr.reserved.clear();
  app.mgr.invalidateList(); // 測試直接改假驅動的機器清單，不能讀到上一個測試的快取
});
const runningLab = () => {
  driver.vms.set(VM, "Running");
  app.mgr.sessions[KEY] = session([VM]);
};

// 用原始 socket 送請求，避免 fetch 先把怪網址「修好」
function raw(request, { closeEarly = false } = {}) {
  return new Promise((resolve) => {
    const s = net.connect(port, "127.0.0.1", () => {
      s.write(request);
      if (closeEarly) {
        s.destroy();
        resolve("");
      }
    });
    let buf = "";
    s.on("data", (d) => (buf += d));
    s.on("end", () => resolve(buf));
    s.on("error", () => resolve(buf));
    s.setTimeout(3000, () => {
      s.destroy();
      resolve(buf);
    });
  });
}
const get = (p) => raw(`GET ${p} HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n`);
const statusOf = (resp) => Number(resp.split(" ")[1]);
const alive = async () => assert.equal((await fetch(base + "/")).status, 200, "服務應該還活著");

test("首頁與 API 正常", async () => {
  await alive();
  const labs = await (await fetch(base + "/api/labs")).json();
  assert.ok(labs.some((l) => l.id === LAB));
});

test("怪網址不會讓服務停掉，也不會回 500", async () => {
  const paths = ["/%", "/%E0%A4%A", "/assets/css", "/assets/", "/x%00y", "/api/labs/%", "/api/labs/UPPER/env", "/api/nope", "/api/labs/no-such-lab/env"];
  for (const p of paths) {
    const code = statusOf(await get(p));
    assert.ok(code >= 400 && code < 500, `${p} 應回 4xx，實際 ${code}`);
  }
  await alive();
});

test("路徑穿越（編碼過的 ../）讀不到網頁資料夾以外的檔案", async () => {
  for (const p of ["/..%2f..%2fserver%2fapp.js", "/assets/..%2f..%2f..%2fserver/app.js", "/%2e%2e%2fpackage.json", "/..%5c..%5cpackage.json"]) {
    const resp = await get(p);
    assert.equal(statusOf(resp), 404, p);
    assert.ok(!resp.includes("createApp") && !resp.includes('"engines"'), `${p} 不應外洩檔案內容`);
  }
});

test("不合法的 HTTP 與方法：回 4xx，服務不停", async () => {
  assert.equal(statusOf(await raw("THIS IS NOT HTTP\r\n\r\n")), 400);
  assert.equal(statusOf(await raw("GET / HTTP/1.1\r\nHost: x\r\nContent-Length: abc\r\n\r\n")), 400);
  assert.equal((await fetch(base + "/", { method: "POST", headers: { origin: base } })).status, 405);
  assert.equal((await fetch(base + "/index.html", { method: "HEAD" })).status, 200);
  await alive();
});

test("開機失敗：解除處理中、頁面看到錯誤、服務不停", async () => {
  driver.vms.set(VM, "Stopped");
  app.mgr.sessions[KEY] = session([VM], { stoppedAt: Date.now() });
  driver.fail.start = true;
  assert.equal((await fetch(`${base}/api/labs/${LAB}/start`, { method: "POST", headers: { origin: base } })).status, 202);
  await waitFor(() => !app.mgr.busy.has(KEY) && app.mgr.liveOf(KEY).state === "error", { msg: "開機失敗後應解除處理中並顯示錯誤" });
  await alive();
});

test("刪除失敗：解除處理中、頁面看到錯誤、紀錄保留可再試", async () => {
  runningLab();
  driver.fail.remove = true;
  assert.equal((await fetch(`${base}/api/labs/${LAB}/env`, { method: "DELETE", headers: { origin: base } })).status, 202);
  await waitFor(() => !app.mgr.busy.has(KEY) && app.mgr.liveOf(KEY).state === "error");
  assert.ok(app.mgr.sessions[KEY]);
  driver.fail.remove = false;
  await fetch(`${base}/api/labs/${LAB}/env`, { method: "DELETE", headers: { origin: base } });
  await waitFor(() => !app.mgr.sessions[KEY]);
});

test("連按兩次建立：只會跑一個建立流程", async () => {
  driver.memDelayMs = 50;
  driver.listDelayMs = 300; // 讓第一個建立流程停在建立中，第二個請求一定撞上「處理中」
  const [a, b] = await Promise.all([1, 2].map(() => fetch(`${base}/api/labs/${LAB}/env`, { method: "POST", headers: { origin: base } })));
  driver.memDelayMs = 0;
  assert.deepEqual([a.status, b.status].sort(), [202, 409]);
  await waitFor(() => app.mgr.liveOf(KEY).state === "ready");
  assert.equal(driver.calls.filter((c) => c === `launch ${VM}`).length, 1);
  driver.calls.length = 0;
});

test("批改時練習機沒回應 → 回報批改失敗，不是 0 分", async () => {
  runningLab();
  driver.fail.exec = true;
  const r = await fetch(`${base}/api/labs/${LAB}/verify`, { method: "POST", headers: { origin: base } });
  assert.equal(r.status, 502);
  assert.match((await r.json()).error, /批改失敗/);
  driver.fail.exec = false;
  const ok = await fetch(`${base}/api/labs/${LAB}/verify`, { method: "POST", headers: { origin: base } });
  assert.equal(ok.status, 200);
  assert.equal((await ok.json()).passed, 1);
});

const upgradeReq = (p, { origin = true } = {}) => `GET ${p} HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\n${origin ? `Origin: http://127.0.0.1:${port}\r\n` : ""}Upgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\nCookie: lp_uid=${TOKEN}\r\n\r\n`;

test("終端機：路徑錯誤、程序啟動失敗都不會讓服務停掉", async () => {
  assert.equal(statusOf(await raw(upgradeReq("/api/labs/%/terminal"))), 403);
  assert.equal(statusOf(await raw(upgradeReq("/api/labs/no-such/terminal"))), 409);
  runningLab();
  driver.shellMode = "error";
  const resp = await raw(upgradeReq(`/api/labs/${LAB}/terminal`));
  assert.equal(statusOf(resp), 101);
  assert.ok(resp.includes("終端機無法啟動"));
  await alive();
});

test("終端機：連線途中就斷線，不會留下沒人收的終端機程序", async () => {
  runningLab();
  driver.listDelayMs = 100; // 讓後端還在查狀態時，對方就斷線
  await raw(upgradeReq(`/api/labs/${LAB}/terminal`), { closeEarly: true });
  await sleep(400); // 等後端查完狀態、處理完這條連線
  assert.equal(driver.shells - driver.killed, 0, `還有 ${driver.shells - driver.killed} 個終端機程序沒被結束`);
  await alive();
});

// 用戶端送出的 WebSocket 訊框（規定要加遮罩）
function clientFrame(opcode, payload) {
  const body = Buffer.from(payload);
  const mask = Buffer.from([1, 2, 3, 4]);
  const masked = Buffer.from(body.map((b, i) => b ^ mask[i % 4]));
  return Buffer.concat([Buffer.from([0x80 | opcode, 0x80 | body.length]), mask, masked]);
}

test("終端機：二進位訊框改大小（連發只處理最後一次），文字訊框才是鍵盤輸入", async () => {
  runningLab();
  driver.resizes = [];
  driver.typed = "";
  await new Promise((resolve) => {
    const s = net.connect(port, "127.0.0.1", () => s.write(upgradeReq(`/api/labs/${LAB}/terminal`)));
    let sent = false;
    s.on("data", () => {
      if (sent) return;
      sent = true;
      s.write(clientFrame(0x2, JSON.stringify({ resize: [100, 30] })));
      s.write(clientFrame(0x2, JSON.stringify({ resize: [132, 40] })));
      s.write(clientFrame(0x2, "not json"));
      s.write(clientFrame(0x1, "ls\r"));
      setTimeout(() => {
        s.destroy();
        resolve();
      }, 400);
    });
  });
  assert.deepEqual(driver.resizes, [[132, 40]]);
  assert.equal(driver.typed, "ls\r");
  await alive();
});

test("關閉服務：有終端機開著也會馬上關好（不會讓重啟卡住）", async () => {
  const d2 = makeFakeDriver([{ name: VM }]);
  const t2 = await fs.mkdtemp(path.join(os.tmpdir(), "lp-app2-"));
  await fs.writeFile(path.join(t2, "sessions.json"), JSON.stringify({ [KEY]: { vms: [VM], createdAt: 1, runningSince: Date.now(), lastActivity: Date.now(), stoppedAt: null } }));
  const app2 = createApp({ root: ROOT, driver: d2, stateFile: path.join(t2, "sessions.json"), policy });
  const { port: p2 } = await app2.start({ port: 0, host: "127.0.0.1", sweep: false });
  const s = net.connect(p2, "127.0.0.1", () => s.write(upgradeReq(`/api/labs/${LAB}/terminal`).replaceAll(`:${port}`, `:${p2}`)));
  await new Promise((r) => s.once("data", r));
  const t0 = Date.now();
  await Promise.race([app2.close(), sleep(3000).then(() => assert.fail("3 秒內沒有關好"))]);
  assert.ok(Date.now() - t0 < 3000);
  s.destroy();
  await fs.rm(t2, { recursive: true, force: true });
});

// ---------- 資安（COMMERCIAL_PLAN 第 2 節 D） ----------
test("資安：網址列的主機名稱不在允許清單就拒絕（擋 DNS rebinding）", async () => {
  const at = (host, p = "/") => raw(`GET ${p} HTTP/1.1\r\nHost: ${host}\r\nConnection: close\r\n\r\n`);
  assert.equal(statusOf(await at(`evil.example:${port}`)), 421);
  assert.equal(statusOf(await at(`evil.example:${port}`, "/api/labs")), 421);
  assert.equal(statusOf(await raw(`GET / HTTP/1.0\r\n\r\n`)), 421, "沒有 Host 標頭也拒絕");
  assert.equal(statusOf(await at(`evil.example@localhost:${port}`)), 421, "含 @ 的怪 Host 也拒絕");
  assert.equal(statusOf(await at(`LOCALHOST:${port}`)), 200, "大小寫不影響");
  assert.equal(statusOf(await at(`localhost:${port}`)), 200);
  assert.equal(statusOf(await at(`127.0.0.1:${port}`, "/api/labs")), 200);
  // 惡意網域指到本機：Origin 與 Host 一致也不行
  const rebind = `GET /api/labs/${LAB}/terminal HTTP/1.1\r\nHost: evil.example:${port}\r\nOrigin: http://evil.example:${port}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n`;
  runningLab();
  assert.equal(statusOf(await raw(rebind)), 403);
});

test("資安：會改變狀態的請求與終端機一定要帶同站的 Origin", async () => {
  assert.equal((await fetch(`${base}/api/labs/${LAB}/env`, { method: "POST" })).status, 403, "沒帶 Origin");
  assert.equal((await fetch(`${base}/api/labs/${LAB}/env`, { method: "POST", headers: { origin: "http://evil.example" } })).status, 403);
  assert.equal((await fetch(`${base}/api/labs/${LAB}/env`, { method: "DELETE" })).status, 403);
  runningLab();
  const shellsBefore = driver.shells;
  assert.equal(statusOf(await raw(upgradeReq(`/api/labs/${LAB}/terminal`, { origin: false }))), 403);
  assert.equal(driver.shells, shellsBefore, "沒帶 Origin 不能開出終端機程序");
  assert.equal((await fetch(`${base}/api/labs/${LAB}/env`)).status, 200, "讀取不需要 Origin");
});

test("資安：終端機連線數上限、請求頻率上限", async () => {
  const d3 = makeFakeDriver([{ name: VM }]);
  const t3 = await fs.mkdtemp(path.join(os.tmpdir(), "lp-app3-"));
  await fs.writeFile(path.join(t3, "sessions.json"), JSON.stringify({ [KEY]: { vms: [VM], createdAt: 1, runningSince: Date.now(), lastActivity: Date.now(), stoppedAt: null } }));
  const security = { allowedHosts: ["127.0.0.1"], maxTerminals: 1, ratePerMin: 2 };
  const app3 = createApp({ root: ROOT, driver: d3, stateFile: path.join(t3, "sessions.json"), policy, security });
  const { port: p3 } = await app3.start({ port: 0, host: "127.0.0.1", sweep: false });
  const b3 = `http://127.0.0.1:${p3}`;
  const req = upgradeReq(`/api/labs/${LAB}/terminal`).replaceAll(`:${port}`, `:${p3}`);
  const first = net.connect(p3, "127.0.0.1", () => first.write(req));
  await new Promise((r) => first.once("data", r));
  const second = await new Promise((resolve) => {
    let buf = "";
    const s = net.connect(p3, "127.0.0.1", () => s.write(req));
    s.on("data", (d) => (buf += d));
    s.on("close", () => resolve(buf));
    s.setTimeout(3000, () => s.destroy());
  });
  assert.ok(second.includes("終端機太多"), "第二條終端機應被拒絕並說明");
  assert.ok(second.includes("[終端機連線已結束]"), "要帶結束標記，頁面才不會一直自動重連");
  assert.equal(d3.shells, 1, "被拒絕的連線不能開出終端機程序");
  first.destroy();
  // 頻率：上限 2 次／分鐘，第 3 次回 429；讀取不受限制
  const post = () => fetch(`${b3}/api/labs/${LAB}/start`, { method: "POST", headers: { origin: b3 } });
  assert.equal((await post()).status, 202);
  assert.equal((await post()).status, 202);
  assert.equal((await post()).status, 429);
  // 離開與刪除不受頻率限制（下課時大家同時關頁）
  assert.equal((await fetch(`${b3}/api/labs/${LAB}/leave`, { method: "POST", headers: { origin: b3 } })).status, 202);
  assert.equal((await fetch(`${b3}/api/labs`)).status, 200);
  await app3.close();
  await fs.rm(t3, { recursive: true, force: true });
});

// ---------- 可變數字 ----------
const labSpec = async () => JSON.parse(await fs.readFile(path.join(ROOT, "labs", LAB, "lab.json"), "utf8")).params;
const defaultsOf = (spec) => Object.fromEntries(Object.entries(spec).map(([k, v]) => [k, String(v.default)]));
async function createAndWait(query = "") {
  const r = await fetch(`${base}/api/labs/${LAB}/env${query}`, { method: "POST", headers: { origin: base } });
  assert.equal(r.status, 202);
  await waitFor(() => app.mgr.liveOf(KEY).state === "ready");
}

test("固定練習：建立時用預設值，存進紀錄、頁面拿得到", async () => {
  const spec = await labSpec();
  assert.ok(spec && Object.keys(spec).length, "第一題應該已經改成有可變數字");
  await createAndWait();
  assert.deepEqual(app.mgr.sessions[KEY].params, defaultsOf(spec));
  const env = await (await fetch(`${base}/api/labs/${LAB}/env`)).json();
  assert.deepEqual(env.params, defaultsOf(spec));
  assert.equal(env.random, false);
});

test("隨機出題：值在題目宣告的範圍內；練習機初始設定用填好值的副本", async () => {
  const spec = await labSpec();
  await createAndWait("?random=1");
  const p = app.mgr.sessions[KEY].params;
  assert.deepEqual(Object.keys(p).sort(), Object.keys(spec).sort());
  for (const [k, v] of Object.entries(spec)) if (v.choices) assert.ok(v.choices.includes(p[k]), `${k}=${p[k]}`);
  assert.equal(app.mgr.sessions[KEY].random, true);
  const body = driver.lastLaunch.userData;
  assert.ok(body.startsWith("#cloud-config"), "初始設定內容直接交給驅動");
  assert.ok(!body.includes("{{"), "初始設定裡不應留下沒填的 {{ }}");
});

test("驗收：把這次抽到的值帶進驗收腳本", async () => {
  await createAndWait("?random=1");
  const p = app.mgr.sessions[KEY].params;
  assert.equal((await fetch(`${base}/api/labs/${LAB}/verify`, { method: "POST", headers: { origin: base } })).status, 200);
  for (const [k, v] of Object.entries(p)) assert.ok(driver.lastScript.includes(`P_${k}='${v}'`), `腳本開頭應有 P_${k}`);
});

test("舊紀錄沒有可變數字：驗收時用預設值", async () => {
  runningLab();
  await fetch(`${base}/api/labs/${LAB}/verify`, { method: "POST", headers: { origin: base } });
  for (const [k, v] of Object.entries(defaultsOf(await labSpec()))) assert.ok(driver.lastScript.includes(`P_${k}='${v}'`));
});

test("舊紀錄缺少新加的可變數字：用預設值補齊，不會批改失敗", async () => {
  runningLab();
  app.mgr.sessions[KEY].params = { group: "qateam" }; // 只有一部分
  await fetch(`${base}/api/labs/${LAB}/verify`, { method: "POST", headers: { origin: base } });
  assert.ok(driver.lastScript.includes("P_group='qateam'"));
  for (const k of Object.keys(await labSpec())) assert.ok(driver.lastScript.includes(`P_${k}=`), `缺 P_${k}`);
});

test("重建中：頁面立刻拿到新抽的值，不會先顯示舊值或預設值", async () => {
  await createAndWait("?random=1");
  driver.memDelayMs = 0;
  let seen = null;
  const orig = driver.remove;
  driver.remove = async (n) => {
    seen = (await (await fetch(`${base}/api/labs/${LAB}/env`)).json()).params;
    return orig(n);
  };
  await createAndWait("?random=1");
  driver.remove = orig;
  assert.deepEqual(seen, app.mgr.sessions[KEY].params, "建立中看到的值應該就是最後的值");
});

test("批改結果存進紀錄檔：後端重啟後還在", async () => {
  runningLab();
  driver.verifyStdout = "PASS s1 ok\n";
  assert.equal((await fetch(`${base}/api/labs/${LAB}/verify`, { method: "POST", headers: { origin: base } })).status, 200);
  assert.equal(app.mgr.sessions[KEY].results.passed, 1);
  await app.mgr.save();
  const saved = JSON.parse(await fs.readFile(path.join(tmp, "sessions.json"), "utf8"));
  assert.equal(saved[KEY].results.passed, 1);
});

test("批改途中被重建：舊成績不會存到新紀錄上", async () => {
  runningLab();
  const orig = driver.execScript;
  driver.execScript = async (n, s) => {
    app.mgr.sessions[KEY] = session([VM]); // 模擬批改還沒回來時，紀錄已換成新的一筆
    return orig(n, s);
  };
  await fetch(`${base}/api/labs/${LAB}/verify`, { method: "POST", headers: { origin: base } });
  driver.execScript = orig;
  assert.equal(app.mgr.sessions[KEY].results, undefined);
  assert.equal(app.mgr.liveOf(KEY).results, null);
});
