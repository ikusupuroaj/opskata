// 網頁伺服器本體：靜態頁面、API、SSE 進度、WebSocket 終端機。
// 由 server.js 啟動；測試時可傳入假的環境驅動（driver），不用真的開 VM。
import http from "node:http";
import fs from "node:fs/promises";
import { createReadStream } from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { acceptUpgrade } from "./ws.js";
import { Shells } from "./terminal.js";
import { LabManager, POLICY, HELP } from "./lifecycle.js";
import { drawParams } from "./params.js";
import { verifyLab } from "./labenv.js";
import { ExamManager } from "./exam.js";

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".woff2": "font/woff2",
};
// style-src 需要 'unsafe-inline'：xterm.js 執行時會動態插入 <style> 設定終端機配色與字距。
// 本專案自己的頁面仍不使用任何 inline 樣式或腳本。
const CSP =
  "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'";
const LAB_ID_RE = /^[a-z0-9-]{1,40}$/;
const stamp = () => new Date().toISOString();

const LOOPBACK = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);

// 資安設定（COMMERCIAL_PLAN 第 2 節 D）。可用環境變數調整；測試時由 createApp 的 security 參數覆寫。
const envNum = (k, d) => (Number.isFinite(Number(process.env[k])) && process.env[k] !== "" && process.env[k] !== undefined ? Number(process.env[k]) : d);
export const SECURITY = {
  // 網址列裡允許的主機名稱（Host 標頭）。預設只有本機：學員從 ssh 通道開 http://localhost:8790。
  // 擋 DNS rebinding（惡意網站把自己的網域指到 127.0.0.1，借學員的瀏覽器操作 opskata）。
  // 要讓別台電腦直接連（LAB_HOST=0.0.0.0）時，把那台主機的名稱或位址加進 LAB_ALLOWED_HOSTS（逗號分隔）。
  allowedHosts: ["localhost", "127.0.0.1", "[::1]", ...(process.env.LAB_ALLOWED_HOSTS || "").split(",").map((h) => h.trim().toLowerCase()).filter(Boolean)],
  maxTerminals: envNum("LAB_MAX_TERMINALS", 10), // 同時開著的終端機上限（每個都是主機上的一組程序）
  ratePerMin: envNum("LAB_RATE_PER_MIN", 60), // 會改變狀態的請求（建立、刪除、驗證…）每人每分鐘上限；全站合計是它的 5 倍
  // 多人共用主機：每人（每個瀏覽器）同時能開幾題（含建立中、排隊中）；0＝不限
  maxPerUser: envNum("LAB_MAX_PER_USER", 1),
  // 每個連線位址（每台電腦）同時能開幾題，擋無痕視窗或換瀏覽器多開；0＝不限。
  // 本機位址（127.0.0.1，學員經 ssh 通道連進來時都是它）分不出人，不套用這一條。
  maxPerIp: envNum("LAB_MAX_PER_IP", 1),
  limitLoopback: false, // 測試用：true 時本機位址也套用「每台電腦幾題」
  // 對外開放時允許的來源網段（OPSKATA_ALLOW，逗號分隔的 IPv4 CIDR，例如 192.168.1.0/24,100.64.0.0/10）。
  // 空的＝不限來源。本機位址一律放行。主機防火牆沒開時，靠這一條守住「只給指定網段連」。
  allowSources: parseCidrs(process.env.OPSKATA_ALLOW || ""),
};

// IPv4 CIDR：解析成 [網路位址, 遮罩]；寫錯的項目直接丟錯（服務啟動時就發現，不默默放行）
export function parseCidrs(text) {
  return text.split(",").map((s) => s.trim()).filter(Boolean).map((s) => {
    const m = s.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})(?:\/(\d{1,2}))?$/);
    const bits = m ? Number(m[5] ?? 32) : -1;
    if (!m || bits > 32 || m.slice(1, 5).some((x) => Number(x) > 255)) throw new Error(`OPSKATA_ALLOW 有看不懂的網段：${s}`);
    const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
    return [(ipv4Num(m.slice(1, 5).join(".")) & mask) >>> 0, mask];
  });
}
function ipv4Num(a) {
  return a.split(".").reduce((n, x) => ((n << 8) + Number(x)) >>> 0, 0);
}
export function sourceAllowed(addr, cidrs) {
  if (!cidrs?.length || LOOPBACK.has(addr)) return true;
  const v4 = addr.startsWith("::ffff:") ? addr.slice(7) : addr;
  if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(v4)) return false; // IPv6 來源：有設定網段時一律不放行
  const n = ipv4Num(v4);
  return cidrs.some(([net, mask]) => ((n & mask) >>> 0) === net);
}

// 使用者代號：第一次來時發一個隨機憑證存在瀏覽器（cookie），代號取它的雜湊前 8 碼，用在練習機名稱。
// 憑證本身不出現在任何名稱或紀錄裡：只知道代號的人冒充不了。沒有登入，換瀏覽器或開無痕視窗就是新的人。
const COOKIE = "lp_uid";
const TOKEN_RE = /^[a-f0-9]{32}$/;
export const ownerOfToken = (t) => crypto.createHash("sha256").update(t).digest("hex").slice(0, 8);

/**
 * @param {object} opts
 * @param {string} opts.root      專案根目錄（底下有 public/、labs/）
 * @param {object} opts.driver    環境驅動
 * @param {string} [opts.stateFile]
 * @param {object} [opts.policy]
 */
// exam：模擬考試設定。enabled 預設＝不是共用模式（OPSKATA_MODE=shared 時關閉）；minutes 給測試縮短時間用
export function createApp({ root, driver, stateFile = path.join(root, "state", "sessions.json"), policy = POLICY, security = SECURITY, exam = {} }) {
  const PUBLIC = path.join(root, "public");
  const LABS = path.join(root, "labs");

  // ---------- 課程資料 ----------
  // who：使用者（ownerOf 的結果）。有給就是「這個人的這一題」：key 與練習機名稱都帶使用者代號，兩個人開同一題各有一套
  async function loadLab(id, who = null) {
    if (!LAB_ID_RE.test(id)) return null;
    const dir = path.join(LABS, id);
    try {
      const lab = JSON.parse(await fs.readFile(path.join(dir, "lab.json"), "utf8"));
      const prefix = who ? `lpvm-${who.owner}-${id}` : `lpvm-${id}`;
      const vms = (lab.vms || []).map((v) => ({ ...v, vmName: `${prefix}-${v.name}` }));
      if (!vms.length) return null;
      const base = { ...lab, id, dir, vms, terminal: lab.terminal || vms[0].name, verifyOn: lab.verifyOn || vms[0].name };
      return who ? { ...base, key: `${who.owner}-${id}`, owner: who.owner, ip: who.ip } : base;
    } catch {
      return null;
    }
  }
  const vmOf = (lab, name) => lab.vms.find((v) => v.name === name);
  async function listLabs() {
    const ids = (await fs.readdir(LABS, { withFileTypes: true })).filter((d) => d.isDirectory()).map((d) => d.name).sort();
    const labs = [];
    for (const id of ids) {
      const l = await loadLab(id);
      if (l) labs.push({ id, title: l.title, exam: l.exam, warmup: l.warmup === true, domain: l.domain, competency: l.competency, competencyId: l.competencyId, minutes: l.minutes, vmCount: l.vms.length });
    }
    return labs;
  }

  const mgr = new LabManager(stateFile, loadLab, driver, policy);
  const verifying = new Set(); // 正在批改的練習（key）
  let createLock = Promise.resolve(); // 建立請求一個一個處理（見 POST /env）
  const shells = new Shells({
    driver,
    keepMs: Math.min(mgr.policy.leaveGraceSec, 120) * 1000, // 斷線後保留多久：和離開頁面刪練習機的時間一致，最多 2 分鐘
    max: security.maxTerminals,
    onError: (s, err) => console.error(`[${stamp()}] ${s.labKey}: 終端機程序錯誤：${err.message}`),
  });
  const sockets = new Set(); // 終端機的連線：對方不回應時 ws.close() 關不掉它，要記到真的斷為止，關閉服務時自己切斷
  mgr.onUnready = (key) => shells.expire(key);
  const exams = new ExamManager({
    file: path.join(path.dirname(stateFile), "exams.json"),
    mgr,
    loadLab,
    listLabs: async () => (await listLabs()).filter((l) => !l.warmup),
    verify: (lab) => verify(lab),
    enabled: exam.enabled ?? process.env.OPSKATA_MODE !== "shared",
    minutes: exam.minutes,
  });

  // 批改：驗收腳本沒有正常輸出時回報「批改失敗」，不要顯示成 0 分。
  // 有「重開機後才算數」的步驟時會先重開練習機（labenv.verifyLab）；重開失敗也算批改失敗。
  async function verify(lab) {
    // 這次抽到的可變數字以 P_名稱 變數加在腳本最前面；舊紀錄沒有就用預設值
    // 題目改版後新加的可變數字，舊紀錄沒有：用預設值補齊，否則 check.sh 的 set -u 會讓批改失敗
    const sessAtStart = mgr.sessions[lab.key]; // 批改中途被重建時，舊結果不能存到新紀錄上
    const params = { ...drawParams(lab.params), ...(sessAtStart?.params || {}) };
    let r;
    try {
      r = await verifyLab(driver, lab, params, {
        reboot: async () => {
          // 第一次檢查後被重建或刪除：不能去重開新的練習機
          if (mgr.sessions[lab.key] !== sessAtStart) throw new Error("批改途中練習環境已重建或刪除");
          if (!(await mgr.reboot(lab.key, lab))) throw new Error("練習機正在處理其他動作，無法重開機");
        },
      });
    } catch (err) {
      r = { results: null, problem: err.message };
    }
    const results = r.results;
    if (!results || !Object.keys(results).length) {
      console.error(`[${stamp()}] ${lab.key}: 批改失敗 ${r.problem || ""}`);
      return null;
    }
    const passed = Object.values(results).filter((x) => x.pass).length;
    const out = { results, passed, total: lab.steps.length, at: new Date().toISOString() };
    const sess = mgr.sessions[lab.key];
    if (!sess || sess !== sessAtStart) return out; // 已重建或已刪除：只回給這次請求，不顯示、不存
    mgr.liveOf(lab.key).results = out;
    sess.results = out; // 存進紀錄：後端重啟後成績還在
    mgr.saveSoon();
    return out;
  }

  // ---------- HTTP 小工具 ----------
  function json(res, code, body) {
    res.writeHead(code, { "Content-Type": MIME[".json"], "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
    res.end(JSON.stringify(body));
  }
  function text(res, code, body) {
    res.writeHead(code, { "Content-Type": "text/plain; charset=utf-8", "X-Content-Type-Options": "nosniff" });
    res.end(body);
  }
  // Host 標頭只接受允許的主機名稱（連接埠不限）
  function hostAllowed(req) {
    const h = req.headers.host;
    // 只接受「名稱或位址＋連接埠」的寫法；含 @、/、空白等的怪 Host 直接拒絕（瀏覽器不會送，但不給 URL 解析寬鬆空間）
    if (!h || !/^[a-z0-9.\-]+(:\d{1,5})?$|^\[[0-9a-f:.]+\](:\d{1,5})?$/i.test(h)) return false;
    let name;
    try {
      name = new URL(`http://${h}`).hostname.toLowerCase();
    } catch {
      return false;
    }
    return security.allowedHosts.includes(name);
  }
  // 會改變狀態的請求與終端機一定要帶 Origin，且和網址列同一個站。
  // 注意：日後加安全標頭時不要用 Referrer-Policy: no-referrer，瀏覽器會把同源 POST 的 Origin 改成 "null"，全部會被擋。
  // 瀏覽器的 POST、DELETE、WebSocket 都會自動帶 Origin；沒帶的是非瀏覽器工具，一律拒絕（D-12）。
  function sameOrigin(req) {
    const origin = req.headers.origin;
    if (!origin) return false;
    try {
      return new URL(origin).host === req.headers.host;
    } catch {
      return false;
    }
  }
  // 請求頻率限制：最近 60 秒內的次數。每人一份（以使用者代號區分），另有全站合計上限（每人上限的 5 倍）
  const recent = new Map(); // owner -> [時間]；"*" 是全站合計
  let lastPrune = 0;
  function rateLimited(owner) {
    const now = Date.now();
    if (now - lastPrune > 60000) {
      // 定期清掉一分鐘內沒再來的人，不讓紀錄只增不減
      lastPrune = now;
      for (const [k, a] of recent) if (!a.length || now - a[a.length - 1] > 60000) recent.delete(k);
    }
    const hit = (k, limit) => {
      const a = recent.get(k) || [];
      while (a.length && now - a[0] > 60000) a.shift();
      if (!a.length) recent.delete(k);
      return a.length >= limit;
    };
    if (hit(owner, security.ratePerMin) || hit("*", security.ratePerMin * 5)) return true;
    for (const k of [owner, "*"]) recent.set(k, [...(recent.get(k) || []), now]);
    return false;
  }

  // 認人：讀瀏覽器帶來的憑證；沒有（或格式不對）就發新的，fresh=true 時回應要帶 Set-Cookie
  function identify(req) {
    let token = null;
    for (const part of (req.headers.cookie || "").split(";")) {
      const [k, v] = part.trim().split("=");
      if (k === COOKIE && TOKEN_RE.test(v || "")) token = v;
    }
    const fresh = !token;
    if (fresh) token = crypto.randomBytes(16).toString("hex");
    const addr = req.socket.remoteAddress || "";
    return { token, fresh, owner: ownerOfToken(token), ip: LOOPBACK.has(addr) && !security.limitLoopback ? null : addr };
  }
  // SameSite=Lax：從課程文件或聊天室點連結進來（跨站開啟）也要帶上，否則會被當成新的人、看不到自己的練習機。
  // 防跨站偽造請求靠的是 sameOrigin（Origin 檢查），不是 SameSite
  const cookieHeader = (token) => `${COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=31536000`;

  // 「每人同時幾題」：回傳擋下的原因（null＝可以開）。mine＝同一個瀏覽器開著的別題（頁面可以問要不要換）
  async function overLimit(lab, who) {
    const others = mgr.holdings().filter((h) => h.key !== lab.key);
    const mine = others.filter((h) => h.owner === who.owner);
    if (security.maxPerUser > 0 && mine.length >= security.maxPerUser) {
      const titles = await Promise.all(mine.map(async (h) => (await loadLab(h.labId))?.title || h.labId));
      return {
        error: `你正在做「${titles.join("」「")}」，同時只能開 ${security.maxPerUser} 題。要開這一題，請先結束那一題。`,
        conflict: { mine: true, labs: mine.map((h, i) => ({ id: h.labId, title: titles[i] })) },
      };
    }
    if (security.maxPerIp > 0 && who.ip) {
      const sameIp = others.filter((h) => h.ip === who.ip);
      if (sameIp.length >= security.maxPerIp)
        return {
          error: `這台電腦已經有練習開著（在另一個瀏覽器或無痕視窗裡），同一台電腦同時只能開 ${security.maxPerIp} 題。請回到那個視窗按「結束練習」；直接關掉那個視窗的話，約 2 分鐘後會自動釋出。`,
          conflict: { mine: false },
        };
    }
    return null;
  }

  async function serveStatic(req, res, pathname) {
    if (req.method !== "GET" && req.method !== "HEAD") return text(res, 405, "不支援的請求方式");
    let rel;
    try {
      rel = decodeURIComponent(pathname);
    } catch {
      return text(res, 400, "網址格式不正確");
    }
    if (rel.includes("\0")) return text(res, 400, "網址格式不正確");
    if (rel.endsWith("/")) rel += "index.html";
    const file = path.normalize(path.join(PUBLIC, rel));
    if (!file.startsWith(PUBLIC + path.sep)) return text(res, 404, "找不到頁面");
    let st;
    try {
      st = await fs.stat(file);
    } catch {
      return text(res, 404, "找不到頁面");
    }
    if (!st.isFile()) return text(res, 404, "找不到頁面");
    res.writeHead(200, {
      "Content-Type": MIME[path.extname(file)] || "application/octet-stream",
      "Content-Length": st.size,
      "Content-Security-Policy": CSP,
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "no-cache",
    });
    if (req.method === "HEAD") return res.end();
    const stream = createReadStream(file);
    stream.on("error", () => res.destroy());
    stream.pipe(res);
  }

  async function route(req, res) {
    const url = new URL(req.url, "http://x");
    const p = url.pathname;
    if (!sourceAllowed(req.socket.remoteAddress || "", security.allowSources)) return text(res, 403, "這台電腦的網段不在允許清單內（請管理員在 sudo opskata 的設定裡加入）。");
    if (!hostAllowed(req)) return text(res, 421, "不接受這個網址。請用 http://localhost:<連接埠>/ 開啟練習入口。");
    const who = identify(req);
    if (who.fresh) res.setHeader("Set-Cookie", cookieHeader(who.token));
    if (!p.startsWith("/api/")) return serveStatic(req, res, p);
    if (req.method !== "GET") {
      if (!sameOrigin(req)) return json(res, 403, { error: "來源不符" });
      // 離開與刪除不限頻率：下課時大家同時關頁，不能因為被限流而讓練習機多留著
      const releasing = /\/(leave|env)$/.test(p) && (req.method === "DELETE" || p.endsWith("/leave"));
      if (!releasing && rateLimited(who.owner)) return json(res, 429, { error: "操作太頻繁，請等一分鐘再試。" });
    }

    if (p === "/api/labs" && req.method === "GET") return json(res, 200, await listLabs());

    // ---------- 模擬考試 ----------
    const em = p.match(/^\/api\/exam(\/[a-z]+)?$/);
    if (em) {
      const act = em[1] || "";
      if (req.method !== "GET" && who.fresh) return json(res, 403, { error: "找不到你的紀錄（瀏覽器的 cookie 可能被清掉了），請重新整理頁面。" });
      const reply = (r) => (r.ok ? json(res, 200, exams.view(who.owner)) : json(res, r.code, { error: r.error, ...(r.conflict ? { conflict: r.conflict } : {}) }));
      const idx = Number(url.searchParams.get("i"));
      if (act === "" && req.method === "GET") return json(res, 200, exams.view(who.owner));
      if (act === "" && req.method === "POST") {
        // 開考前不能有自己開著的練習（記憶體要留給考題）。replace=1：使用者確認先結束那些練習
        if (exams.cleaning.has(who.owner)) return json(res, 409, { error: "上一場模擬考試的練習機還在刪除中，請等一兩分鐘再開始。" });
        const mine = mgr.holdings().filter((h) => h.owner === who.owner);
        if (mine.length && !exams.running(who.owner)) {
          if (url.searchParams.get("replace") !== "1") {
            const titles = await Promise.all(mine.map(async (h) => (await loadLab(h.labId))?.title || h.labId));
            return json(res, 409, { error: `你還開著練習「${titles.join("」「")}」。開始模擬考試前要先結束它，要結束並開始嗎？`, conflict: { mine: true } });
          }
          for (const h of mine) await mgr.destroy(h.key, "使用者開始模擬考試，刪除練習機");
          if (mgr.holdings().some((h) => h.owner === who.owner)) return json(res, 409, { error: "那一題的練習機正在處理中（建立或刪除），請等一下再按一次。" });
        }
        return reply(await exams.start(who, url.searchParams.get("kind")));
      }
      if (act === "" && req.method === "DELETE") return reply(exams.abandon(who.owner));
      if (act === "/goto" && req.method === "POST") return reply(exams.goto(who.owner, idx));
      if (act === "/rebuild" && req.method === "POST") return reply(exams.rebuild(who.owner, url.searchParams.get("i") === "base" ? "base" : idx));
      if (act === "/submit" && req.method === "POST") return reply(exams.submit(who.owner));
      if (act === "/history" && req.method === "DELETE") return reply(await exams.deleteHistory(who.owner, Number(url.searchParams.get("at"))));
      return json(res, 405, { error: "不支援的請求方式" });
    }

    const m = p.match(/^\/api\/labs\/([a-z0-9-]+)(\/[a-z]+)?$/);
    if (!m) return json(res, 404, { error: "找不到這個功能" });
    const lab = await loadLab(m[1], who);
    if (!lab) return json(res, 404, { error: "找不到這個練習" });
    const action = m[2] || "";
    const key = lab.key;
    // 練習環境的操作一定要帶著頁面拿到的憑證：沒帶的（非瀏覽器工具、cookie 被清掉）每次都會是新的人，
    // 建出來的機器自己也刪不掉，還能繞過「每人幾題」。題目內容（action 為空）不需要
    if (action !== "" && who.fresh) return json(res, 403, { error: "找不到你的練習紀錄（瀏覽器的 cookie 可能被清掉了），請重新整理頁面。" });

    // 模擬考試進行中：練習頁不能開新練習、也不能動考題的練習機（舊的練習分頁關掉時送的「離開」不能把考題刪掉）
    if (action !== "" && exams.running(who.owner) && (exams.pinned(key) || !(action === "/events" || (action === "/env" && req.method === "GET")))) {
      // 考題：舊練習分頁的離開、刪除當作沒發生；狀態與即時更新也不給（不透露正在考哪幾題、抽到的數字）
      if (exams.pinned(key) && (action === "/leave" || req.method === "DELETE")) return json(res, 202, { state: "exam" });
      return json(res, 409, { error: "模擬考試進行中：交卷或放棄模擬考試之後才能開練習。" });
    }
    if (action === "" && req.method === "GET") {
      const { dir, checks, solutions, key: _k, owner: _o, ip: _i, ...pub } = lab; // 驗收與解答腳本的檔名、使用者資訊不給頁面
      return json(res, 200, { ...pub, vms: lab.vms.map(({ name, image, cpus, memory, disks, nics }) => ({ name, image, cpus, memory, disks, nics })) });
    }
    if (action === "/env" && req.method === "GET") {
      await mgr.refresh(key);
      return json(res, 200, mgr.snapshot(key));
    }
    if (action === "/env" && req.method === "POST") {
      // replace=1：使用者確認「結束我正在做的那一題，改開這一題」。只能結束自己的，別人的（同一台電腦的其他視窗）不行。
      // 刪機可能要幾十秒，放在下面的鎖外面做，不讓其他人的建立請求跟著等
      const replace = url.searchParams.get("replace") === "1";
      if (replace && (await overLimit(lab, who))?.conflict.mine)
        for (const h of mgr.holdings()) if (h.owner === who.owner && h.key !== key) await mgr.destroy(h.key, "使用者改開別的題目，刪除練習機");
      // 同一時間只處理一個建立請求：「檢查名額」到「登記預留」之間要等主機回報記憶體，
      // 兩個請求同時進來會都看到「還沒開任何題」而各開一題
      const prev = createLock;
      let unlock;
      createLock = new Promise((r) => (unlock = r));
      await prev;
      try {
      const block = await overLimit(lab, who);
      if (block?.conflict.mine && replace) return json(res, 409, { error: "那一題的練習機正在處理中（建立或刪除），請等一下再按一次。" });
      if (block) return json(res, 409, block);
      const r = await mgr.create(lab, { random: url.searchParams.get("random") === "1" });
      return json(res, r.ok ? 202 : r.code, r.ok ? { state: r.queued ? "queued" : "creating" } : { error: r.error });
      } finally {
        unlock();
      }
    }
    if ((action === "/env" && req.method === "DELETE") || (action === "/leave" && req.method === "POST")) {
      const note = action === "/leave" ? "使用者離開練習，刪除練習機" : "使用者結束練習，刪除練習機";
      mgr.background(mgr.destroy(key, note), key);
      return json(res, 202, { state: "deleting" });
    }
    if (action === "/start" && req.method === "POST") {
      mgr.background(mgr.start(key), key);
      return json(res, 202, { state: "starting" });
    }
    if (action === "/events" && req.method === "GET") {
      res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-store", Connection: "keep-alive" });
      res.on("error", () => {});
      if (req.destroyed || res.destroyed) return; // 前面等待時對方已斷線，不要留下永遠不清的監聽
      mgr.attach(key, res);
      const ka = setInterval(() => res.write(": keep-alive\n\n"), 20000);
      req.on("close", () => {
        clearInterval(ka);
        mgr.detach(key, res);
      });
      return;
    }
    if (action === "/verify" && req.method === "POST") {
      // 同一題同時只批改一次：有重開機的批改約 20 秒，期間再按驗證不能讓兩次批改互撞
      if (verifying.has(key)) return json(res, 409, { error: "正在批改中，請稍候" });
      verifying.add(key);
      let out;
      try {
        if ((await mgr.refresh(key)) !== "ready") return json(res, 409, { error: "練習環境還沒就緒" });
        mgr.touch(key);
        out = await verify(lab);
      } finally {
        verifying.delete(key);
      }
      if (!out) return json(res, 502, { error: "批改失敗：練習機沒有回應。請稍等幾秒再按一次「驗證」；一直失敗請重新建立練習機。" });
      return json(res, 200, out);
    }
    return json(res, 405, { error: "不支援的請求方式" });
  }

  const server = http.createServer(async (req, res) => {
    try {
      await route(req, res);
    } catch (err) {
      console.error(`[${stamp()}] ${req.method} ${req.url}: ${err.stack || err.message}`);
      if (!res.headersSent) json(res, 500, { error: `伺服器發生錯誤，請稍後再試。${HELP.retry.replace("失敗", "發生")}` });
      else res.destroy();
    }
  });
  server.on("clientError", (err, socket) => {
    if (socket.writable) socket.end("HTTP/1.1 400 Bad Request\r\n\r\n");
    else socket.destroy();
  });

  // ---------- 終端機（WebSocket） ----------
  async function upgrade(req, socket) {
    socket.on("error", () => {});
    sockets.add(socket); // 一進來就記：還在查狀態時關閉服務，也切得到
    socket.on("close", () => sockets.delete(socket));
    const url = new URL(req.url, "http://x");
    const m = url.pathname.match(/^\/api\/labs\/([a-z0-9-]+)\/terminal$/) || url.pathname.match(/^\/api\/(exam)\/terminal$/);
    if (!m || !sourceAllowed(req.socket.remoteAddress || "", security.allowSources) || !hostAllowed(req) || !sameOrigin(req)) return socket.end("HTTP/1.1 403 Forbidden\r\n\r\n");
    // 終端機只給開這一題的本人：沒有憑證（頁面一定先拿到）就拒絕，不發新的
    const who = identify(req);
    if (who.fresh) return socket.end("HTTP/1.1 403 Forbidden\r\n\r\n");
    // 模擬考試：終端機一律連到共用的 base（考生從 base ssh 到各題主機）；考試中不能從練習頁的網址連考題的終端機
    const lab = m[1] === "exam" ? exams.terminalLab(who.owner) : await loadLab(m[1], who);
    if (lab && m[1] !== "exam" && exams.pinned(lab.key)) return socket.end("HTTP/1.1 409 Conflict\r\n\r\n");
    if (!lab || (await mgr.refresh(lab.key)) !== "ready") return socket.end("HTTP/1.1 409 Conflict\r\n\r\n");
    const vm = vmOf(lab, url.searchParams.get("vm") || lab.terminal);
    if (!vm) return socket.end("HTTP/1.1 404 Not Found\r\n\r\n");
    if (socket.destroyed) return; // 前面等待時對方已斷線：不要開出沒人收的終端機程序
    // 查狀態的時候剛好交卷：不能再開
    if (m[1] === "exam" && !exams.terminalLab(who.owner)) return socket.end("HTTP/1.1 409 Conflict\r\n\r\n");
    const ws = acceptUpgrade(req, socket);
    if (!ws) return;
    const sid = url.searchParams.get("sid");
    const size = [Number(url.searchParams.get("cols")) || 100, Number(url.searchParams.get("rows")) || 30];
    let shell = shells.find(lab.key, vm.vmName, sid);
    if (shell) shells.attach(shell, ws, size);
    else if (shells.room()) {
      shell = shells.open(lab.key, vm.vmName, sid, ws, size);
      if (m[1] === "exam") shell.onDrop = exams.trackTerminal(who.owner, { destroy: () => shells.drop(shell) }); // 交卷、放棄時切斷
    } else {
      // 用文字說明後結束；帶「終端機連線已結束」讓頁面不要自動重連，改顯示「重新連線」按鈕
      console.error(`[${stamp()}] ${lab.key}: 終端機連線數已達上限 ${security.maxTerminals}，拒絕新的連線`);
      ws.send(`\r\n[同時開著的終端機太多（上限 ${security.maxTerminals} 個）。請關掉其他opskata 分頁後再按「重新連線」]\r\n[終端機連線已結束]\r\n`);
      ws.close();
      return;
    }
    let lastTouch = 0;
    let resizeTimer = null;
    ws.on("close", () => clearTimeout(resizeTimer));
    ws.on("message", (msg) => {
      if (shell.ws !== ws) return; // 已被新的連線接手：晚到的按鍵不算
      // 文字訊框＝鍵盤輸入；二進位訊框＝控制訊息（目前只有改大小：{"resize":[cols,rows]}）
      if (Buffer.isBuffer(msg)) {
        let to;
        try {
          to = JSON.parse(msg.toString("utf8")).resize;
        } catch {
          return;
        }
        if (!Array.isArray(to)) return;
        clearTimeout(resizeTimer); // 拖拉視窗時會連發，只處理最後一次
        resizeTimer = setTimeout(() => shell.ws === ws && shells.resize(shell, Number(to[0]), Number(to[1])), 150);
        return;
      }
      shells.write(shell, msg);
      const now = Date.now();
      if (now - lastTouch > 10000) {
        lastTouch = now;
        if (m[1] === "exam") exams.touch(who.owner); // 模擬考試：看不出在哪一題作答，base 和各題都算有在用
        else mgr.touch(lab.key); // 終端機有打字才算「有在使用」
      }
    });
  }
  server.on("upgrade", (req, socket) => {
    upgrade(req, socket).catch((err) => {
      console.error(`[${stamp()}] upgrade ${req.url}: ${err.stack || err.message}`);
      socket.destroy();
    });
  });

  return {
    server,
    mgr,
    exams,
    async start({ port, host, sweep = true }) {
      await mgr.load();
      await exams.load(); // 在盤點前：考題的練習機要先標成「不套用離開頁面自動刪除」
      if (sweep) mgr.startSweeper();
      await new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen(port, host, () => {
          server.off("error", reject);
          resolve();
        });
      });
      return server.address();
    },
    async close() {
      mgr.stop();
      exams.stop();
      server.closeAllConnections?.();
      // 升級成 WebSocket 的終端機連線不歸 http 伺服器管，要自己切斷，否則 server.close 會一直等（ctl.sh restart 會卡住）
      shells.closeAll();
      for (const s of sockets) s.destroy();
      await new Promise((r) => server.close(() => r()));
      await mgr.save().catch(() => {});
    },
  };
}
