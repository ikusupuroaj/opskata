// 測試共用：用這台電腦的 Chrome 開真的網頁（無視窗、不裝 npm 套件，走 Chrome 內建的 DevTools 協定）。
// 每次都用全新的暫存設定檔，不碰使用者平常的 Chrome；只連得到本機的測試網站。
// 找不到 Chrome 時 findChrome() 回 null，由測試標示「跳過」。路徑不在下面清單裡時用環境變數 CHROME_PATH 指定。
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { waitFor } from "./helpers.js";

export function findChrome() {
  if (process.env.CHROME_PATH) return process.env.CHROME_PATH; // 指定了就照用，路徑錯要失敗，不能悄悄跳過
  const names = ["google-chrome", "google-chrome-stable", "chromium", "chromium-browser"];
  return ["/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", ...["/usr/bin", "/usr/local/bin"].flatMap((d) => names.map((n) => path.join(d, n)))].find((p) => fs.existsSync(p)) || null;
}
export const NO_CHROME = findChrome() ? false : "這台電腦沒有 Chrome，畫面測試沒有執行（可用 CHROME_PATH 指定路徑）";

const REPLY_MS = 6000; // 每個動作平常不到 0.1 秒；超過就當作沒反應，不要讓測試一直掛著
const stalled = (msg) => Object.assign(new Error(msg), { stalled: true });

export async function launchChrome() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lp-chrome-"));
  const proc = spawn(findChrome(), [
    "--headless=new", "--remote-debugging-port=0", `--user-data-dir=${dir}`, "--no-first-run", "--no-default-browser-check", "--use-mock-keychain", "--password-store=basic",
    "--disable-background-networking", "--disable-component-update", "--disable-sync", "--disable-extensions", "--mute-audio", "--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1", "about:blank",
  ], { stdio: ["ignore", "ignore", "pipe"] });
  const exited = new Promise((r) => { proc.once("exit", r); proc.once("error", r); }); // 不等 close：子程序還握著輸出管線時會一直等不到
  const cleanup = () => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  const reap = () => { proc.kill("SIGKILL"); try { cleanup(); } catch { /* Chrome 還沒完全停，留給系統清 */ } }; // 測試中途結束時，不留下沒人管的 Chrome 與暫存資料夾
  process.once("exit", reap);
  const url = await new Promise((resolve, reject) => {
    let log = "";
    const timer = setTimeout(() => { proc.kill("SIGKILL"); reject(new Error(`Chrome 30 秒內沒有開起來：${log.slice(-500)}`)); }, 30000);
    proc.stderr.on("data", (d) => { log += d; const m = /DevTools listening on (ws:\S+)/.exec(log); if (m) { clearTimeout(timer); resolve(m[1]); } });
    proc.once("error", (e) => { clearTimeout(timer); reject(e); });
    proc.once("exit", (code) => { clearTimeout(timer); reject(new Error(`Chrome 開不起來（${code}）：${log.slice(-500)}`)); });
  }).catch(async (e) => { await exited; process.off("exit", reap); cleanup(); throw e; });

  const ws = new WebSocket(url), waiting = new Map(), pages = new Map();
  let seq = 0;
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = () => j(new Error("連不上 Chrome")); });
  ws.onclose = () => { for (const p of waiting.values()) p.reject(new Error("Chrome 中途關閉")); waiting.clear(); };
  ws.onmessage = (ev) => {
    const m = JSON.parse(ev.data);
    if (m.id) { const p = waiting.get(m.id); waiting.delete(m.id); return m.error ? p?.reject(new Error(`${p.method}：${m.error.message}`)) : p?.resolve(m.result); }
    pages.get(m.sessionId)?.(m.method, m.params);
  };
  const send = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
    if (ws.readyState !== 1) return reject(new Error("Chrome 已經關閉"));
    const id = ++seq, timer = setTimeout(() => { waiting.delete(id); reject(stalled(`Chrome ${REPLY_MS / 1000} 秒內沒有回應：${method} ${(params.expression || params.url || "").slice(0, 120)}`)); }, REPLY_MS);
    const done = (fn) => (x) => { clearTimeout(timer); fn(x); };
    waiting.set(id, { resolve: done(resolve), reject: done(reject), method });
    ws.send(JSON.stringify({ id, method, params, sessionId }));
  });

  /**
   * 開一個全新的分頁（瀏覽器紀錄是空的）。
   * clock：指定起始時間（毫秒）就由測試控制時鐘，用 page.tick(毫秒) 往前走。missing：這些網址一律回 404。
   */
  async function newPage({ width = 1280, height = 800, clock = null, missing = [] } = {}) {
    const { browserContextId } = await send("Target.createBrowserContext");
    const { targetId } = await send("Target.createTarget", { url: "about:blank", browserContextId });
    const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true });
    const cdp = (method, params) => send(method, params, sessionId);
    const resize = (w, h = height) => cdp("Emulation.setDeviceMetricsOverride", { width: w, height: h, deviceScaleFactor: 1, mobile: w < 768 });
    const errors = []; // 網頁裡沒接住的錯誤
    let loaded = 0;
    pages.set(sessionId, (method, p) => {
      if (method === "Runtime.exceptionThrown") errors.push(p.exceptionDetails.exception?.description || p.exceptionDetails.text);
      if (method === "Page.loadEventFired") loaded++;
      if (method === "Fetch.requestPaused") cdp("Fetch.fulfillRequest", { requestId: p.requestId, responseCode: 404 }).catch(() => {});
    });
    try {
      await Promise.all([cdp("Page.enable"), cdp("Runtime.enable")]);
      if (missing.length) await cdp("Fetch.enable", { patterns: missing.map((urlPattern) => ({ urlPattern })) });
      if (clock !== null) await cdp("Page.addScriptToEvaluateOnNewDocument", { source: `(${fakeClock})(${clock})` });
      await resize(width);
    } catch (e) { pages.delete(sessionId); send("Target.disposeBrowserContext", { browserContextId }).catch(() => {}); throw e; }
    const page = {
      errors,
      resize,
      async goto(to) {
        const n = loaded;
        cdp("Page.navigate", { url: to }).catch(() => {});
        await waitFor(() => loaded > n, { timeoutMs: 10000, msg: `頁面沒有載入：${to}` }).catch(async (e) => {
          // 還在等網站時，分頁不回應任何呼叫：先停止載入，再看分頁是否正常
          try { await cdp("Page.stopLoading"); await cdp("Runtime.evaluate", { expression: "1" }); } catch (err) { throw stalled(`${e.message}（分頁異常：${err.message}）`); } // Chrome 的問題：換分頁重跑
          throw e; // 分頁正常，是網站沒把頁面送出來：真的失敗，不重跑
        });
      },
      /** 按瀏覽器的「上一頁」 */
      async back() { const h = await cdp("Page.getNavigationHistory"); await cdp("Page.navigateToHistoryEntry", { entryId: h.entries[h.currentIndex - 1].id }); },
      /** 在網頁裡執行一個函式並拿回結果；args 只能放能轉成 JSON 的值 */
      async run(fn, ...args) {
        const r = await cdp("Runtime.evaluate", { expression: `(${fn})(...${JSON.stringify(args)})`, awaitPromise: true, returnByValue: true });
        if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
        return r.result.value;
      },
      wait: (fn, msg, ...args) => waitFor(() => page.run(fn, ...args), { timeoutMs: 10000, msg }),
      tick: (ms) => page.run((n) => window.__tick(n), ms),
      /** 找到元素中心點；被別的東西蓋住就丟錯（真人也點不到） */
      point: (sel, nth = 0) => page.run((s, i) => {
        const n = document.querySelectorAll(s)[i];
        if (!n) throw new Error(`找不到 ${s} 第 ${i + 1} 個`);
        n.scrollIntoView({ block: "nearest", behavior: "instant" });
        const r = n.getBoundingClientRect(), p = { x: r.left + r.width / 2, y: r.top + r.height / 2 }, hit = document.elementFromPoint(p.x, p.y);
        if (!hit || !(n.contains(hit) || hit.contains(n))) throw new Error(`${s} 點不到（看不見或被蓋住）`);
        return p;
      }, sel, nth),
      /** 真的滑鼠點擊。count：瀏覽器認定的連點次數，雙擊的第二下是 2 */
      async clickAt({ x, y }, count = 1) { for (const type of ["mousePressed", "mouseReleased"]) await cdp("Input.dispatchMouseEvent", { type, x, y, button: "left", clickCount: count }); },
      async click(sel, nth = 0) { await page.clickAt(await page.point(sel, nth)); },
      /** 真的按鍵。code：鍵盤上的位置；key：打出來的字（注音輸入法下兩者不同）。repeat：按住不放的重複觸發 */
      async press(code, key = code, { repeat = false } = {}) {
        const vk = { Enter: 13, Space: 32, Tab: 9 }[code] || (/^Digit\d$/.test(code) ? 48 + Number(code[5]) : /^Key[A-Z]$/.test(code) ? code.charCodeAt(3) : 0);
        const text = code === "Enter" ? "\r" : key.length === 1 ? key : undefined;
        await cdp("Input.dispatchKeyEvent", { type: text ? "keyDown" : "rawKeyDown", code, key, text, autoRepeat: repeat, windowsVirtualKeyCode: vk });
        if (!repeat) await cdp("Input.dispatchKeyEvent", { type: "keyUp", code, key, windowsVirtualKeyCode: vk });
      },
      async close() { pages.delete(sessionId); await send("Target.disposeBrowserContext", { browserContextId }); },
    };
    return page;
  }
  /**
   * 開一個新分頁跑 fn(page)，跑完就關。電腦很忙時 Chrome 偶爾整個沒反應：換新分頁從頭重跑，最多 3 次。
   * 只有「沒反應」才重跑；檢查沒過（assert）一律直接算失敗，不會重試到過為止。
   */
  async function withPage(opts, fn) {
    for (let n = 1; ; n++) {
      let page;
      try {
        page = await newPage(opts);
        return await fn(page);
      } catch (e) {
        if (!e.stalled || n === 3) throw e;
        console.error(`Chrome 沒有反應，換新分頁重跑（第 ${n} 次）：${e.message}`);
      } finally { await page?.close().catch(() => {}); }
    }
  }
  async function close() {
    send("Browser.close").catch(() => {});
    const timer = setTimeout(() => proc.kill("SIGKILL"), 5000);
    await exited;
    process.off("exit", reap);
    clearTimeout(timer);
    ws.close();
    proc.stderr.destroy();
    cleanup();
  }
  return { newPage, withPage, close };
}

// 這個函式會整段送進網頁，在網站的程式之前執行：時間停住不動，只有 __tick 會往前走，並依序觸發到期的計時器
function fakeClock(start) {
  const RealDate = Date, timers = new Map();
  let now = start, seq = 0;
  window.Date = class extends RealDate {
    constructor(...a) { a.length ? super(...a) : super(now); }
    static now() { return now; }
  };
  const add = (every) => (fn, ms = 0, ...args) => { timers.set(++seq, { fn, args, at: now + Math.max(1, ms), every: every && Math.max(1, ms) }); return seq; };
  window.setTimeout = add(false);
  window.setInterval = add(true);
  window.clearTimeout = window.clearInterval = (id) => { timers.delete(id); };
  window.__tick = (ms) => {
    const end = now + ms;
    for (;;) {
      let id = null, t = null;
      for (const [k, v] of timers) if (v.at <= end && (!t || v.at < t.at)) { id = k; t = v; }
      if (!t) break;
      now = t.at;
      if (t.every) t.at += t.every; else timers.delete(id);
      t.fn(...t.args);
    }
    now = end;
  };
}
