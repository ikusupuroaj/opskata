// 模擬考試：依 LFCS 領域權重抽題、嚴格計時（不暫停）、邊考邊開練習機、交卷或時間到統一批改。
// 規則：
//   1. 只在個人模式（OPSKATA_MODE 不是 shared）開放：同一個人要同時開好幾台練習機。
//   2. 正式版固定 21 題 120 分鐘，各領域固定題數（FULL_QUOTA），出題（2026-12-08 使用者定）：
//      前 2 場正式版都沒出現的題目這一場一定出（必考題）；剩下的名額隨機抽，
//      上一場沒出的比重 3、上一場有出的比重 1——任何連續 3 場，每一題至少出現一次，又不會變成兩份考卷輪流出。
//      每人保留最近 3 場正式版的成績與出題紀錄（exams-history.json，交卷批改完才記，放棄的不算）。
//      短版 6 題 40 分鐘、照權重隨機抽，不記成績、不影響出題。
//      每題都用隨機數字建立（每次考的數字不同）。
//   3. 和實考一樣有一台共用的起點主機 base：整場只有一個終端機，連在 base 上；考生用 ssh 連到題目指定的主機作答、
//      做完 exit 回來。各題的主機改名為 q<題號>-<原名>（例如 q05-node01），題目文字跟著換；原本的名稱在題目內仍可用。
//   4. 題目的練習機邊考邊開：到哪一題就建哪一題，建好後預先建下一題；換題時，還沒開好、也不是新的「下一題」的建立
//      直接取消（不讓用不到的題目佔住 Multipass）。主機記憶體不夠時：先刪「預先建好但還沒看過」的題目（沒損失，
//      之後再建）；還不夠就把最久沒回去、還開著的題目先批改一次（暫定分數）再「關機保留」——作答內容都在，
//      回到那一題時開回來（約 30 秒）、暫定分數作廢。一定等關機完成、記憶體放出來才建新的。只有主機硬碟快不夠時，
//      才退回舊做法：批改定案後刪除（不能再改）。base 不會被騰掉。
//   5. 考試中這些練習機不套用「離開頁面自動刪除」「連續開機上限」「關機後自動刪除」；在終端機打字算所有考題都有在用。
//      閒置關機仍會發生（例如整場沒打字），回到那一題或查詢狀態時自動開回來。
//   6. 時間到自動交卷。批改：每題的分數＝通過步驟數／總步驟數；總分＝各題平均，67% 及格。沒看過的題目 0 分。
//      交卷時還在建立的題目直接取消、記 0 分（考生還沒辦法作答），不等它建完；關機保留、沒再回去的題目用暫定分數，
//      不用開機。
//   7. 考試狀態存在 exams.json（後端重啟後接著考、計時照走）。每人只留最近一次考試。
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { renderText } from "./params.js";
import { sizeMb } from "./labenv.js";
import { examAlias, vmHostnames, renameHosts, examRenameScript, examBaseHostsScript, EXAM_BASE_KEYGEN } from "./labenv.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const DOMAIN_WEIGHTS = { 維運部署: 25, 網路: 25, 儲存: 20, 基本指令: 20, 使用者與群組: 10 };
// 正式版各領域固定題數（2026-12-08 使用者定）：照權重算 21 題時多出來那題會給維運或網路，使用者與群組只有 2 題、
// 5 題要考 3 場才輪完；寫死 3 題讓兩場剛好考完 35 題
export const FULL_QUOTA = { 維運部署: 5, 網路: 5, 儲存: 4, 基本指令: 4, 使用者與群組: 3 };
export const KINDS = {
  full: { label: "正式版", minutes: 120, count: () => 21, quota: FULL_QUOTA, rotate: true },
  short: { label: "短版", minutes: 40, count: () => 6 },
};
// 關機保留的機器硬碟照佔，之後的題目還要建（每題最多約 5～10 GB）：可用硬碟扣掉保留量後不到這麼多，就退回「批改定案後刪除」
const PARK_DISK_MB = 20480;
export const PASS_PERCENT = 67;
const BASE_MB = 512; // base 的記憶體（見 baseLab）
let TICK_MS = 5000; // 多久檢查一次要不要暫停計時
let RETRY_MS = 15000; // 等記憶體、補機器時多久重試一次
let GRADE_WAIT_MS = 20000; // 待批改多久重試一次
let GRADE_RETRY_MS = 15 * 60000; // 待批改最多等多久
let HEARTBEAT_MS = 30000; // 考試進行中多久存一次檔（留下後端還活著的時間）
/** 測試用：縮短各種等待 */
export function _timing(t) {
  ({ TICK_MS = TICK_MS, RETRY_MS = RETRY_MS, GRADE_WAIT_MS = GRADE_WAIT_MS, GRADE_RETRY_MS = GRADE_RETRY_MS, HEARTBEAT_MS = HEARTBEAT_MS } = t);
}
const stamp = () => new Date().toISOString();
const shuffle = (a, rng = Math.random) => {
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
};

/**
 * 分配各領域題數再各領域抽題、打亂順序。有 quota 時照固定題數（不超過該領域現有題數，不夠的由權重大的領域補）；
 * 沒有時依領域權重分配（最大餘數法），每個有題目的領域至少 1 題。
 * recent：最近幾場正式版各自的題目代號，新的在前 [上一場, 上上場]。
 *   有兩場紀錄時，兩場都沒出現的題目一定出（必考題）；剩下的名額不重複地加權隨機抽：上一場沒出的比重 3、有出的比重 1。
 *   每場在一個領域至少用掉 quota 題、而 quota×2 ≥ 該領域題數，所以必考題不會超過名額（見 test/exam.test.js）。
 * @param {{id:string, domain:string}[]} labs  可出題的題目（不含暖身）
 */
export function drawQuestions(labs, n, rng = Math.random, { quota = null, recent = [] } = {}) {
  const byDomain = {};
  for (const l of labs) if (DOMAIN_WEIGHTS[l.domain]) (byDomain[l.domain] ||= []).push(l);
  const domains = Object.keys(byDomain);
  const total = Math.min(n, labs.filter((l) => byDomain[l.domain]).length);
  const wsum = domains.reduce((a, d) => a + DOMAIN_WEIGHTS[d], 0);
  const alloc = quota
    ? Object.fromEntries(domains.map((d) => [d, Math.min(byDomain[d].length, quota[d] ?? 0)]))
    : Object.fromEntries(domains.map((d) => [d, Math.min(byDomain[d].length, Math.max(1, Math.floor((total * DOMAIN_WEIGHTS[d]) / wsum)))]));
  // 補到 total：照「應得題數的小數部分」大的先補；某領域題目用完就跳過
  const frac = (d) => (total * DOMAIN_WEIGHTS[d]) / wsum - alloc[d];
  let sum = Object.values(alloc).reduce((a, b) => a + b, 0);
  while (sum < total) {
    const d = domains.filter((x) => alloc[x] < byDomain[x].length).sort((a, b) => frac(b) - frac(a))[0];
    if (!d) break;
    alloc[d]++;
    sum++;
  }
  // 題數少（短版）時「至少 1 題」可能超過總數：從權重小的領域往回扣
  while (sum > total) {
    const d = domains.filter((x) => alloc[x] > 1).sort((a, b) => frac(a) - frac(b))[0] || domains.filter((x) => alloc[x] > 0).sort((a, b) => DOMAIN_WEIGHTS[a] - DOMAIN_WEIGHTS[b])[0];
    alloc[d]--;
    sum--;
  }
  const last = new Set(recent[0] || []);
  const prev = new Set(recent[1] || []);
  const picked = domains.flatMap((d) => {
    const pool = byDomain[d];
    // 必考題：前兩場都沒出現（要有兩場紀錄才算）；萬一超過名額（例如記憶體只放得下部分題目）就隨機取名額內的
    const due = recent.length >= 2 ? shuffle(pool.filter((l) => !last.has(l.id) && !prev.has(l.id)), rng) : [];
    if (due.length > alloc[d]) console.log(`[${stamp()}] 抽題：${d} 前 2 場都沒出的題目有 ${due.length} 題，超過名額 ${alloc[d]}，這次只能出其中 ${alloc[d]} 題（連續 3 場考完全部的保證這次不成立；題庫加題後請檢查配額×2 ≥ 題數）`);
    const must = due.slice(0, alloc[d]);
    const out = [...must];
    let rest = pool.filter((l) => !must.includes(l));
    while (out.length < alloc[d] && rest.length) {
      const w = rest.map((l) => (last.has(l.id) ? 1 : 3));
      let r = rng() * w.reduce((a, b) => a + b, 0);
      let k = 0;
      while (k < rest.length - 1 && (r -= w[k]) >= 0) k++;
      out.push(rest[k]);
      rest = rest.filter((_, j) => j !== k);
    }
    return out;
  });
  return shuffle(picked, rng);
}

/** 一題的對答案資料：每一步的說明（填好那一場的數字、換成考試主機名稱）＋批改結果；題目原文。給成績頁與歷史成績用 */
export function reviewOf(q, params) {
  const fill = (t) => renameHosts(params ? renderText(t, params) : String(t).replace(/\{\{\s*\w+\s*\}\}/g, "…"), q.hostMap);
  const res = q.result?.results;
  return {
    text: params ? renameHosts(renderText(q.text, params), q.hostMap) : null,
    steps: (q.stepDefs || []).map((st) => ({ id: st.id, title: fill(st.title), pass: res?.[st.id]?.pass ?? null, msg: res?.[st.id]?.message != null ? renameHosts(String(res[st.id].message), q.hostMap) : null })),
  };
}

export const HISTORY_KEEP = 3;
/** 格式對的歷史紀錄才用（手動改過、寫到一半的略過，不讓開考或入口頁出錯） */
const okRecord = (h) => !!h && Array.isArray(h.questions) && h.questions.every((q) => q && typeof q.labId === "string") && !!h.summary && Array.isArray(h.summary.domains);

export class ExamManager {
  /**
   * @param {object} o
   * @param {string} o.file          考試狀態檔
   * @param {import("./lifecycle.js").LabManager} o.mgr
   * @param {(id:string, who?:object)=>Promise<object|null>} o.loadLab
   * @param {()=>Promise<object[]>} o.listLabs   可出題的題目（id、title、domain…）
   * @param {(lab:object)=>Promise<object|null>} o.verify  批改（app.js 的 verify）
   * @param {boolean} o.enabled      是否開放（個人模式）
   * @param {object} [o.minutes]     測試用：覆寫各版本的分鐘數 { full, short }
   */
  constructor({ file, mgr, loadLab, listLabs, verify, enabled, minutes = {} }) {
    Object.assign(this, { file, mgr, loadLab, listLabs, verify, enabled, minutes });
    this.driver = mgr.driver;
    this.exams = new Map(); // owner -> 考試
    this.jobs = new Map(); // owner -> { chain, pending }：同一場考試的機器動作一個一個做
    this.timers = new Map(); // owner -> 時間到的計時器
    this.waiting = 0; // 等著「建好後接上 base」的數量（測試用來判斷是否都處理完）
    this.cleaning = new Set(); // 放棄後還在刪練習機的人：刪完前不能開新的一場（同一題的練習機名稱相同）
    this.sockets = new Map(); // owner -> 考試終端機連線：交卷、放棄時一律切斷
    this._saveChain = Promise.resolve();
    this.historyFile = file.replace(/\.json$/, "") + "-history.json"; // 每人最近 3 場正式版 { owner: { exams: [新的在前] } }
    this.history = {};
    // 考試中的練習機不套用「離開頁面自動刪除」等自動規則（見 lifecycle.js 的 keep）
    mgr.keep = (key) => this.pinned(key);
    // Multipass 恢復後：每場進行中的考試重新同步（開回機器、重接 base）
    mgr.recoverHooks?.add(() => {
      for (const ex of this.exams.values()) if (this.#alive(ex)) this.#sync(ex);
    });
    this._ticker = setInterval(() => {
      let live = false;
      for (const ex of this.exams.values())
        if (this.#alive(ex)) {
          live = true;
          this.#tick(ex);
        }
      // 定期存檔留下「後端還活著」的時間：後端當掉重啟時，停擺那段不算考生的時間（見 load）
      if (live && Date.now() - (this._lastBeat || 0) >= HEARTBEAT_MS) {
        this._lastBeat = Date.now();
        this.save().catch(() => {});
      }
    }, TICK_MS);
    this._ticker.unref?.();
  }

  // ---------- 計時暫停 ----------
  // 不是考生造成的中斷（練習機服務中斷、主機記憶體不夠開不了目前這題、機器意外消失正在補回、base 不能用）
  // 期間暫停計時，恢復後接著算。截止時間＝開考時的截止時間＋累計暫停時間。
  deadline(ex) {
    return ex.endsAt + (ex.pausedMs || 0) + (ex.pausedSince ? Date.now() - ex.pausedSince : 0);
  }
  #pauseReason(ex) {
    if (this.mgr.service?.().down) return "練習機服務（Multipass）暫時中斷，系統正在自動恢復";
    const cq = ex.questions[ex.current];
    if (ex.baseLost) return "base 意外消失，正在自動補回";
    if (!cq.final && cq.lost) return "這一題的練習機意外消失，正在自動補回";
    if (!cq.final && cq.waitRoom) return "主機記憶體不夠，等其他程式釋出記憶體後自動開這一題";
    return null;
  }
  #tick(ex) {
    const reason = this.#pauseReason(ex);
    const now = Date.now();
    if (reason && !ex.pausedSince) {
      ex.pausedSince = now;
      ex.pauseReason = reason;
      console.log(`[${stamp()}] ${ex.owner}: 模擬考試計時暫停（${reason}）`);
      clearTimeout(this.timers.get(ex.owner));
      this.timers.delete(ex.owner);
      this.save().catch(() => {});
    } else if (reason && ex.pauseReason !== reason) {
      ex.pauseReason = reason;
    } else if (!reason && ex.pausedSince) {
      ex.pausedMs = (ex.pausedMs || 0) + (now - ex.pausedSince);
      console.log(`[${stamp()}] ${ex.owner}: 模擬考試計時繼續（暫停 ${Math.round((now - ex.pausedSince) / 1000)} 秒）`);
      ex.pausedSince = null;
      ex.pauseReason = null;
      this.save().catch(() => {});
      this.#arm(ex);
    }
    // 等記憶體、機器消失時定期重試；有題目待批改時重試批改
    const cq = ex.questions[ex.current];
    // 機器不見了（沒有紀錄、也不在建立中）：不用等頁面輪詢，自己補
    const gone = (!cq.final && cq.built && !this.#held(cq.key)) || (ex.basePub && !this.#held(ex.baseKey));
    // 建立途中失敗、留下不完整的機器：自己重建，不等考生按
    const broken = (k) => this.mgr.sessions[k]?.incomplete && !this.mgr.busy.has(k) && !this.mgr.reserved.has(k);
    const half = (!cq.final && broken(cq.key) && (cq.autoRebuilds || 0) < 2) || (broken(ex.baseKey) && (ex.baseAutoRebuilds || 0) < 2);
    // 機器在、但目前這題沒接上 base（例如崩潰恢復時機器還在開機，那一次同步沒接成）：定期再接，不等考生切題
    const idle = (k) => this.#held(k) && !this.mgr.busy.has(k) && !this.mgr.reserved.has(k);
    const detached = (!cq.final && cq.built && !cq.attached && idle(cq.key)) || (!ex.basePub && idle(ex.baseKey));
    if (!this.mgr.service?.().down && ((!cq.final && (cq.waitRoom || cq.lost)) || ex.baseLost || gone || half || detached)) {
      if (now - (ex.lastRetry || 0) >= RETRY_MS) {
        ex.lastRetry = now;
        this.#sync(ex);
      }
    }
  }

  // ---------- 存檔 ----------
  async load() {
    try {
      this.history = JSON.parse(await fs.readFile(this.historyFile, "utf8")) || {};
    } catch (err) {
      if (err.code !== "ENOENT") console.error(`[${stamp()}] 讀不懂模擬考試出題紀錄（${err.message}），輪流抽題從頭開始`);
    }
    let data = {};
    try {
      data = JSON.parse(await fs.readFile(this.file, "utf8"));
    } catch (err) {
      if (err.code !== "ENOENT") console.error(`[${stamp()}] 讀不懂模擬考試紀錄（${err.message}），當作沒有進行中的考試`);
    }
    for (const [owner, ex] of Object.entries(data || {})) {
      if (owner === "__savedAt") continue;
      if (!ex || !Array.isArray(ex.questions) || !ex.baseKey) continue; // 沒有 baseKey 的是舊格式（改版前的考試），不接著考
      this.exams.set(owner, ex);
      // 後端停擺（當機、主機重開）期間考生用不了練習機：那段時間補回考試時間
      const gap = data.__savedAt ? Date.now() - data.__savedAt : 0;
      if (ex.state === "active" && gap > 2 * HEARTBEAT_MS) {
        if (ex.pausedSince) ex.pausedMs = (ex.pausedMs || 0) + (data.__savedAt - ex.pausedSince);
        ex.pausedMs = (ex.pausedMs || 0) + gap;
        ex.pausedSince = null;
        ex.pauseReason = null;
        console.log(`[${stamp()}] ${owner}: 後端停擺 ${Math.round(gap / 1000)} 秒，補回模擬考試時間`);
      }
      if (ex.state === "active") this.#arm(ex);
      else if (ex.state === "grading") this.#job(ex, () => this.#finish(ex, ex.reason || "交卷")); // 批改到一半後端重啟：接著改
    }
  }
  save() {
    const run = async () => {
      await fs.mkdir(path.dirname(this.file), { recursive: true });
      const tmp = `${this.file}.tmp-${process.pid}`;
      await fs.writeFile(tmp, JSON.stringify({ ...Object.fromEntries(this.exams), __savedAt: Date.now() }, null, 2));
      await fs.rename(tmp, this.file);
    };
    const p = this._saveChain.then(run, run);
    this._saveChain = p.catch((err) => console.error(`[${stamp()}] 模擬考試存檔失敗：${err.message}`));
    return p;
  }
  // 一個接一個存（兩場同時考完不會寫到同一個暫存檔）
  saveHistory() {
    const run = async () => {
      await fs.mkdir(path.dirname(this.historyFile), { recursive: true });
      const tmp = `${this.historyFile}.tmp-${process.pid}`;
      await fs.writeFile(tmp, JSON.stringify(this.history, null, 2));
      await fs.rename(tmp, this.historyFile);
    };
    const p = (this._historyChain || Promise.resolve()).then(run, run);
    this._historyChain = p.catch(() => {});
    return p;
  }
  stop() {
    clearInterval(this._ticker);
    for (const t of this.timers.values()) clearTimeout(t);
    this.timers.clear();
  }
  trackTerminal(owner, socket) {
    if (!this.sockets.has(owner)) this.sockets.set(owner, new Set());
    const set = this.sockets.get(owner);
    set.add(socket);
    socket.on("close", () => set.delete(socket));
  }
  #cut(owner) {
    for (const s of this.sockets.get(owner) || []) s.destroy();
    this.sockets.delete(owner);
  }

  // ---------- 查詢 ----------
  running(owner) {
    const ex = this.exams.get(owner);
    return ex && (ex.state === "active" || ex.state === "grading") ? ex : null;
  }
  pinned(key) {
    for (const ex of this.exams.values())
      if ((ex.state === "active" || ex.state === "grading") && (key === ex.baseKey || ex.questions.some((q) => q.key === key))) return true;
    return false;
  }
  // 共用 base 的「題目」資料：一台 512 MB 的 Ubuntu，給練習機管理照一般題目建立
  baseLab(ex) {
    return {
      id: "exam-base",
      key: ex.baseKey,
      owner: ex.owner,
      ip: ex.ip,
      title: "模擬考試 base",
      dir: HERE,
      params: {},
      steps: [],
      terminal: "base",
      verifyOn: "base",
      vms: [{ name: "base", image: "24.04", cpus: 1, memory: "512M", disk: "5G", cloudInit: "exam-base.yaml", vmName: `lpvm-${ex.owner}-exam-base-base` }],
    };
  }
  // 終端機只在考試進行中開放，一律連到 base
  terminalLab(owner) {
    const ex = this.exams.get(owner);
    return ex && ex.state === "active" ? this.baseLab(ex) : null;
  }
  // 在終端機打字：考生是從 base ssh 到各題主機作答，網站看不出在哪一題，所以全部算有在用（不閒置關機）
  touch(owner) {
    const ex = this.exams.get(owner);
    if (!ex || ex.state !== "active") return;
    this.mgr.touch(ex.baseKey);
    for (const q of ex.questions) if (!q.final) this.mgr.touch(q.key);
  }

  #envOf(key) {
    const live = this.mgr.liveOf(key);
    const held = this.#held(key);
    return { state: held ? live.state : "pending", error: held ? live.error : null, log: live.log.slice(-3) };
  }

  /** 這個人最近幾場正式版（新的在前），只留格式對的 */
  historyOf(owner) {
    const list = this.history[owner]?.exams;
    return Array.isArray(list) ? list.filter(okRecord) : [];
  }

  /** 刪掉一筆歷史成績（用開考時間認是哪一場）。考試中不能刪：出題已經參考過這些紀錄 */
  async deleteHistory(owner, startedAt) {
    const st = this.exams.get(owner)?.state;
    if (st === "active" || st === "grading") return { code: 409, error: "模擬考試進行中，交卷或放棄之後才能刪除成績。" };
    const list = this.historyOf(owner);
    const rest = list.filter((h) => h.startedAt !== startedAt);
    if (rest.length === list.length) return { code: 404, error: "找不到這筆成績（可能已經刪除），請重新整理頁面。" };
    this.history[owner] = { exams: rest };
    await this.saveHistory();
    console.log(`[${stamp()}] ${owner}: 刪除一筆正式版成績（剩 ${rest.length} 筆）`);
    return { ok: true };
  }

  /** 給頁面的畫面資料。考試中不透露題目名稱與領域（實考也不會說），交卷後才給。 */
  view(owner) {
    const ex = this.exams.get(owner);
    const base = { enabled: this.enabled, now: Date.now(), kinds: Object.fromEntries(Object.entries(KINDS).map(([k, v]) => [k, { label: v.label, minutes: this.minutes[k] ?? v.minutes }])), passPercent: PASS_PERCENT, history: ex?.state === "active" ? [] : this.historyOf(owner) }; // 考試中頁面每 2 秒查一次，不帶歷史成績
    if (!ex) return { ...base, exam: null };
    if (ex.state === "active" && !ex.pausedSince && Date.now() >= this.deadline(ex)) this.submit(owner, "時間到"); // 計時器沒觸發（例如電腦睡眠）時補上
    if (ex.state === "active") {
      // base 或正在做的這一題被閒置關機了：開回來（頁面每 2 秒查一次，會一直觸發到開好為止）
      const stopped = (k) => this.mgr.sessions[k] && this.mgr.sessions[k].stoppedAt !== null && !this.mgr.busy.has(k);
      // 開著但還沒接上 base（上次接的時候 base 還沒好等等）：再接一次
      const up = (k) => this.mgr.sessions[k]?.stoppedAt === null && !this.mgr.busy.has(k) && !this.mgr.reserved.has(k);
      const cq = ex.questions[ex.current];
      const unattached = (up(ex.baseKey) && !ex.basePub) || (!cq.final && up(cq.key) && !cq.attached);
      const gone = (k) => !this.#held(k); // 機器不見了（例如被系統強制結束後清掉）：補回
      let missing = gone(ex.baseKey) || (!cq.final && gone(cq.key));
      if (missing && Date.now() - (ex.lastRetry || 0) >= RETRY_MS) ex.lastRetry = Date.now(); // 每 RETRY_MS 最多補一次
      else missing = false;
      if (stopped(ex.baseKey) || stopped(cq.key) || unattached || missing) this.#sync(ex);
    }
    const done = ex.state === "finished";
    const questions = ex.questions.map((q, i) => {
      const live = this.mgr.liveOf(q.key);
      const s = this.mgr.sessions[q.key];
      // 交卷後一律用考試那一場記下來的數字（機器已刪；同一題之後開的練習機數字不同）
      const params = (done && q.params) || live.pending?.params || s?.params || q.params || null;
      const out = {
        index: i,
        host: q.host,
        hosts: q.vms.map((v) => v.alias),
        // 還沒抽數字前不給題目文字（建立時就會抽好）；主機名稱換成考試用的名稱
        text: params ? renameHosts(renderText(q.text, params), q.hostMap) : null,
        visited: !!q.visitedAt,
        final: !!q.final,
        parked: !!q.parked, // 記憶體不夠時關機保留：回到這一題會自動開機（約 30 秒）
        env: q.final ? null : { ...this.#envOf(q.key), attached: !!q.attached, queue: this.mgr.queueInfo(q.key) },
        problem: q.problem || null,
        notice: q.notice || null, // 例如「練習機意外消失，已補回，請重做」
        pending: ex.state === "grading" && !!q.pendingGrade, // 批改時進不去練習機：稍後自動重批，不判 0 分
      };
      if (done) {
        // 對答案：每一步的說明（填好這一場的數字、換成考試主機名稱）＋批改結果（沒作答的題目沒有結果，只列步驟）
        const rv = reviewOf(q, params);
        Object.assign(out, { labId: q.labId, title: q.title, domain: q.domain, competency: q.competency, result: q.result, steps: rv.steps, text: rv.text });
      }
      return out;
    });
    const benv = this.#envOf(ex.baseKey);
    return {
      ...base,
      exam: {
        kind: ex.kind,
        label: KINDS[ex.kind].label,
        state: ex.state,
        reason: ex.reason || null,
        startedAt: ex.startedAt,
        endsAt: this.deadline(ex), // 已加上暫停的時間
        paused: ex.pausedSince ? { since: ex.pausedSince, reason: ex.pauseReason } : null,
        service: this.mgr.service?.() ?? { down: false },
        finishedAt: ex.finishedAt || null,
        current: ex.current,
        base: done ? null : { ...benv, ready: benv.state === "ready" && !!ex.basePub, problem: ex.baseProblem || null },
        questions,
        summary: done ? ex.summary : null,
      },
    };
  }

  // ---------- 動作 ----------
  /** 開始新的一場。回傳 { ok } 或 { code, error }。 */
  async start(who, kind) {
    if (!this.enabled) return { code: 403, error: "模擬考試只在「個人模式」開放（同一個人要同時開好幾台練習機）。請管理員在 sudo opskata → 設定 → 安裝模式改成個人。" };
    if (!KINDS[kind]) return { code: 400, error: "不認得的考試版本" };
    if (this.running(who.owner)) return { code: 409, error: "已經有一場模擬考試在進行中" };
    if (this.cleaning.has(who.owner)) return { code: 409, error: "上一場模擬考試的練習機還在刪除中，請等一兩分鐘再開始。" };
    if (this.mgr.service?.().down) return { code: 503, error: "練習機服務（Multipass）暫時中斷，系統正在自動恢復，請等一兩分鐘再開始。" };
    // 開考前檢查：base＋一題要放得下；只抽這台主機開得起來的題目
    const all = await this.listLabs();
    const head = await this.mgr.memHeadroom?.().catch(() => null);
    const reserve = this.mgr.policy.memReserveMb;
    let labs = all;
    if (head !== null && head !== undefined) {
      const room = head - reserve - BASE_MB;
      const mem = new Map();
      for (const l of all) {
        const lab = await this.loadLab(l.id, who).catch(() => null);
        mem.set(l.id, lab ? lab.vms.reduce((a, v) => a + sizeMb(v.memory), 0) : Infinity);
      }
      labs = all.filter((l) => mem.get(l.id) <= room);
      if (!labs.length) {
        const min = Math.min(...mem.values());
        return { code: 507, error: `主機記憶體不夠開考：至少要 ${reserve + BASE_MB + min} MB（保留給主機 ${reserve}＋base ${BASE_MB}＋最小的一題 ${min}），目前可用約 ${Math.max(0, Math.round(head))} MB。請關掉其他練習或不用的程式後再試。` };
      }
      if (labs.length < all.length) console.log(`[${stamp()}] ${who.owner}: 主機記憶體只放得下 ${labs.length}/${all.length} 題，從這些題目抽`);
    }
    const K = KINDS[kind];
    const recent = K.rotate ? this.historyOf(who.owner).slice(0, 2).map((h) => h.questions.map((q) => q.labId)) : [];
    const picked = drawQuestions(labs, K.count(), Math.random, { quota: K.quota || null, recent });
    if (!picked.length) return { code: 500, error: "題庫是空的，無法出題" };
    const now = Date.now();
    const minutes = this.minutes[kind] ?? KINDS[kind].minutes;
    const questions = [];
    for (const [i, l] of picked.entries()) {
      const lab = await this.loadLab(l.id, who);
      const hn = await vmHostnames(lab); // 機器名稱 -> 題目設定的主機名稱
      const hostMap = Object.fromEntries(lab.vms.map((v) => [hn[v.name], examAlias(i, hn[v.name])]));
      const taskHost = lab.task?.host || hn[lab.terminal];
      questions.push({
        labId: l.id,
        key: lab.key,
        title: lab.title,
        domain: lab.domain,
        competency: lab.competency,
        host: hostMap[taskHost] || examAlias(i, taskHost),
        hostMap,
        vms: lab.vms.map((v) => ({ name: v.name, alias: hostMap[hn[v.name]] })),
        text: lab.task?.text || lab.scenario,
        steps: lab.steps.length,
        stepDefs: lab.steps.map((st) => ({ id: st.id, title: st.title })), // 成績頁逐步對答案用（標題的數字交卷後再填）
        built: false,
        attached: false,
        visitedAt: null,
        final: false,
        result: null,
        problem: null,
      });
    }
    const ex = { owner: who.owner, ip: who.ip, kind, state: "active", startedAt: now, endsAt: now + minutes * 60000, pausedMs: 0, pausedSince: null, pauseReason: null, current: 0, baseKey: `${who.owner}-exam-base`, basePub: null, baseProblem: null, hosts: {}, questions };
    ex.questions[0].visitedAt = now;
    this.exams.set(who.owner, ex);
    console.log(`[${stamp()}] ${who.owner}: 開始模擬考試（${KINDS[kind].label}，${questions.length} 題，${minutes} 分鐘）`);
    await this.save();
    this.#arm(ex);
    return { ok: true };
  }

  goto(owner, index) {
    const ex = this.exams.get(owner);
    if (!ex || ex.state !== "active") return { code: 409, error: "沒有進行中的模擬考試" };
    if (!Number.isInteger(index) || index < 0 || index >= ex.questions.length) return { code: 400, error: "沒有這一題" };
    const prev = ex.questions[ex.current];
    if (ex.current !== index && prev && !prev.lost) prev.notice = null; // 看過了、換題就收起「已補回」提示
    ex.current = index;
    ex.questions[index].visitedAt = Date.now();
    // 還在建、也還沒開好過的題目，如果不是這一題、也不是這一題的下一題：取消（考生用不到，別讓它佔住 Multipass 與記憶體）
    const next = ex.questions.findIndex((q, j) => j > index && !q.final);
    ex.questions.forEach((q, j) => {
      if (j === index || j === next) {
        // 之前登記取消、但還沒生效（又回到這一題）：撤回，讓它照常建完
        if (this.mgr.uncancel?.(q.key)) {
          q.built = true;
          console.log(`[${stamp()}] ${ex.owner}: 回到第 ${j + 1} 題，撤回取消建立`);
        }
        return;
      }
      if (q.final || q.readyOnce) return;
      if (this.mgr.cancelBuild?.(q.key)) {
        q.built = false;
        console.log(`[${stamp()}] ${ex.owner}: 換到第 ${index + 1} 題，取消還在建立的第 ${j + 1} 題`);
      }
    });
    this.save().catch(() => {});
    this.#sync(ex);
    return { ok: true };
  }

  // 重建目前這一題（建立失敗或練習機壞掉時）：換一組新的隨機數字，從頭做。index 為 "base" 時重建共用 base
  rebuild(owner, index) {
    const ex = this.exams.get(owner);
    if (!ex || ex.state !== "active") return { code: 409, error: "沒有進行中的模擬考試" };
    if (index === "base") {
      ex.rebuildBase = true;
      ex.basePub = null; // 頁面看到 base 不是「可以用」就先不連終端機（舊的 base 馬上會被刪）
      this.#sync(ex);
      return { ok: true };
    }
    const q = ex.questions[index];
    if (!q || index !== ex.current) return { code: 400, error: "只能重建目前這一題" };
    if (q.final) return { code: 409, error: "這一題已經批改定案，不能重建" };
    q.rebuild = true;
    this.#sync(ex);
    return { ok: true };
  }

  submit(owner, reason = "交卷") {
    const ex = this.exams.get(owner);
    if (!ex || ex.state !== "active") return { code: 409, error: "沒有進行中的模擬考試" };
    if (ex.pausedSince) {
      ex.pausedMs = (ex.pausedMs || 0) + (Date.now() - ex.pausedSince);
      ex.pausedSince = null;
    }
    ex.state = "grading";
    ex.reason = reason;
    clearTimeout(this.timers.get(owner));
    this.timers.delete(owner);
    this.#cut(owner); // 交卷後不能再改：開著的終端機一律切斷
    // 還在建立的（考生還沒辦法作答）：取消，不等它建完；base 也用不到了
    for (const q of ex.questions) if (!q.final && !q.readyOnce) this.mgr.cancelBuild?.(q.key);
    this.mgr.cancelBuild?.(ex.baseKey);
    console.log(`[${stamp()}] ${owner}: 模擬考試${reason}，開始批改`);
    this.save().catch(() => {});
    this.#job(ex, () => this.#finish(ex, reason));
    return { ok: true };
  }

  // 放棄：不批改，直接刪掉所有練習機（含 base），也不留成績
  abandon(owner) {
    const ex = this.exams.get(owner);
    if (!ex) return { code: 409, error: "沒有模擬考試" };
    const wasRunning = ex.state === "active" || ex.state === "grading";
    this.exams.delete(owner);
    clearTimeout(this.timers.get(owner));
    this.timers.delete(owner);
    this.save().catch(() => {});
    if (wasRunning) {
      this.#cut(owner);
      this.cleaning.add(owner);
      // 還在建立的直接取消，不等它建完再刪（2026-12-08 實考：等建立中的下一題卡了 2 分多鐘）
      for (const key of [...ex.questions.map((q) => q.key), ex.baseKey]) this.mgr.cancelBuild?.(key);
      console.log(`[${stamp()}] ${owner}: 放棄模擬考試，刪除練習機`);
      // 進行中的批改看到考試已移除會停下來；建立中的練習機等它建好再刪
      this.#job(ex, async () => {
        for (const key of [...ex.questions.map((q) => q.key), ex.baseKey]) {
          await this.#waitIdle(key);
          await this.mgr.destroy(key, "放棄模擬考試，刪除練習機").catch(() => {});
        }
      }).finally(() => this.cleaning.delete(owner));
    }
    return { ok: true };
  }

  // ---------- 內部 ----------
  #arm(ex) {
    clearTimeout(this.timers.get(ex.owner));
    if (!ex.pausedSince) {
      const t = setTimeout(() => {
        if (ex.pausedSince) return; // 暫停中：恢復時會重新設定
        if (Date.now() < this.deadline(ex) - 500) return this.#arm(ex); // 期間暫停過：截止時間往後了
        this.submit(ex.owner, "時間到");
      }, Math.max(0, this.deadline(ex) - Date.now()));
      this.timers.set(ex.owner, t);
    }
    this.#sync(ex);
  }
  #alive(ex) {
    return ex.state === "active" && this.exams.get(ex.owner) === ex;
  }

  // 同一場考試的機器動作排成一列；新的同步請求在排隊時合併成一次
  #job(ex, fn) {
    const j = this.jobs.get(ex.owner) || { chain: Promise.resolve(), pending: false };
    this.jobs.set(ex.owner, j);
    j.chain = j.chain.then(fn).catch((err) => console.error(`[${stamp()}] ${ex.owner}: 模擬考試處理失敗：${err.stack || err.message}`));
    return j.chain;
  }
  #sync(ex) {
    const j = this.jobs.get(ex.owner);
    if (j?.pending) return;
    this.#job(ex, async () => {
      this.jobs.get(ex.owner).pending = false;
      if (!this.#alive(ex)) return;
      const cur = ex.current;
      await this.#ensureBase(ex);
      if (!ex.basePub) this.#baseLater(ex); // 目前這一題已定案（沒有機器可接）時也要讓 base 可以用
      await this.#ensure(ex, cur, { evict: true });
      if (this.#held(ex.questions[cur].key)) this.#attachLater(ex, cur, true);
    });
    this.jobs.get(ex.owner).pending = true;
  }

  // 第 i 題建好後：接上 base（改名、放金鑰、base 的名稱表）；prebuild 時再預先建下一題。
  // 等這一題建好再預建下一題：建立中的記憶體會同時算在「預留」和「已用」，太早算會誤判不夠
  #attachLater(ex, i, prebuild) {
    this.waiting++;
    this.#waitIdle(ex.questions[i].key)
      .then(() =>
        this.#job(ex, async () => {
          if (!this.#alive(ex)) return;
          await this.#attach(ex, i);
          if (!prebuild || ex.current !== i) return;
          if (this.mgr.pressure && this.mgr.pressure !== "ok") return; // 主機記憶體吃緊：不預先建下一題
          const next = ex.questions.findIndex((q, j) => j > i && !q.final);
          if (next < 0 || this.#held(ex.questions[next].key)) return;
          await this.#ensure(ex, next, { evict: false });
          if (this.#held(ex.questions[next].key)) this.#attachLater(ex, next, false);
        }),
      )
      .finally(() => this.waiting--);
  }

  // base 建好或開好後產生金鑰、寫名稱表（不佔住工作列等它開機）
  #baseLater(ex) {
    this.waiting++;
    this.#waitIdle(ex.baseKey)
      .then(() => this.#job(ex, async () => this.#alive(ex) && !ex.basePub && (await this.#baseReady(ex))))
      .finally(() => this.waiting--);
  }

  #who(ex) {
    return { owner: ex.owner, ip: ex.ip };
  }
  #held(key) {
    return !!this.mgr.sessions[key] || this.mgr.busy.has(key) || this.mgr.reserved.has(key);
  }
  // 這一題的機器要刪掉或重建：馬上從 base 的名稱表拿掉（位址可能被下一台新機器拿到，不能讓 ssh 連錯題）
  async #forget(ex, q) {
    q.attached = false;
    if (!q.vms.some((v) => v.alias in ex.hosts)) return;
    for (const v of q.vms) delete ex.hosts[v.alias];
    if (ex.basePub && this.mgr.sessions[ex.baseKey] && !this.mgr.busy.has(ex.baseKey) && (await this.mgr.refresh(ex.baseKey)) === "ready") await this.#pushBaseHosts(ex);
  }

  // 共用 base：沒有就建、關機了就開；建好後產生金鑰（見 #baseReady）
  async #ensureBase(ex) {
    const key = ex.baseKey;
    if (ex.rebuildBase) {
      ex.rebuildBase = false;
      if (this.#held(key)) {
        await this.#waitIdle(key);
        await this.mgr.destroy(key, "模擬考試：重建 base");
      }
      ex.basePub = null;
      for (const q of ex.questions) q.attached = false; // 新的 base 金鑰要重新放到每一題
    }
    if (this.mgr.busy.has(key) || this.mgr.reserved.has(key)) return;
    // 建立途中失敗（例如 Multipass 中斷太久）：自動重建，最多 2 次，之後請考生按「重建 base」
    if (this.mgr.sessions[key]?.incomplete && (ex.baseAutoRebuilds || 0) < 2) {
      ex.baseAutoRebuilds = (ex.baseAutoRebuilds || 0) + 1;
      console.error(`[${stamp()}] ${ex.owner}: 模擬考試 base 建立沒有完成，自動重建（第 ${ex.baseAutoRebuilds} 次）`);
      ex.rebuildBase = true;
      return this.#ensureBase(ex);
    }
    if (this.mgr.sessions[key]) {
      if ((await this.mgr.refresh(key)) === "stopped") {
        await this.mgr.start(key);
        const st = await this.mgr.refresh(key);
        ex.baseProblem = st === "stopped" ? "base 開不起來，請按「重建 base」" : null;
        ex.basePub = null; // 開回來後位址可能變：重新產生（金鑰還在，只是再讀一次）並重寫名稱表、重新接上各題
        for (const q of ex.questions) q.attached = false;
      }
      return;
    }
    if (ex.basePub && !ex.baseLost) {
      ex.baseLost = true; // 原本好好的 base 不見了（不是剛開考）：補回期間暫停計時
      console.error(`[${stamp()}] ${ex.owner}: 模擬考試 base 意外消失，自動補回`);
    }
    ex.basePub = null;
    for (const q of ex.questions) q.attached = false;
    const ok = await this.#createWithRoom(ex, this.baseLab(ex), -1, true);
    ex.baseProblem = ok ? null : ex.baseProblem;
  }

  // base 可以用了嗎：等它建好或開好、沒有金鑰就產生並寫好名稱表。回傳 true＝可以接題目
  async #baseReady(ex) {
    const key = ex.baseKey;
    if (!this.#held(key)) return false;
    await this.#waitIdle(key);
    let st = await this.mgr.refresh(key);
    if (st === "stopped") {
      await this.mgr.start(key);
      st = await this.mgr.refresh(key);
    }
    if (st !== "ready") return false;
    if (ex.basePub) return true;
    const vm = this.baseLab(ex).vms[0].vmName;
    const r = await this.driver.execScript(vm, EXAM_BASE_KEYGEN);
    const pub = r.code === 0 ? (r.stdout || "").match(/^PUBKEY (.+)$/m)?.[1] : null;
    if (!pub) {
      ex.baseProblem = "base 設定失敗（產生 ssh 金鑰），請按「重建 base」";
      console.error(`[${stamp()}] ${ex.owner}: base 產生金鑰失敗：${(r.stderr || "").slice(-300)}`);
      return false;
    }
    ex.basePub = pub;
    ex.baseProblem = null;
    ex.baseLost = false;
    await this.#pushBaseHosts(ex);
    await this.save();
    return true;
  }
  async #pushBaseHosts(ex) {
    const vm = this.baseLab(ex).vms[0].vmName;
    const r = await this.driver.execScript(vm, examBaseHostsScript(Object.entries(ex.hosts).map(([alias, ip]) => ({ alias, ip }))));
    if (r.code !== 0) console.error(`[${stamp()}] ${ex.owner}: 更新 base 的主機名稱表失敗：${(r.stderr || "").slice(-300)}`);
    return r.code === 0;
  }

  // 把建好的第 i 題接上 base：各台改成考試名稱、放 base 的公鑰，base 的名稱表加上這幾台
  async #attach(ex, i) {
    const q = ex.questions[i];
    if (q.final || q.attached || !this.mgr.sessions[q.key]) return;
    if (!(await this.#baseReady(ex))) return;
    if ((await this.mgr.refresh(q.key)) !== "ready") return;
    q.readyOnce = true; // 開好過：之後不見了才算「意外消失」（建到一半失敗不算）
    q.params = this.mgr.sessions[q.key]?.params || q.params || null; // 交卷後機器刪了，成績頁還要用這組數字顯示題目
    const lab = await this.loadLab(q.labId, this.#who(ex));
    const hosts = [];
    for (const v of lab.vms) {
      const ip = (await this.driver.info(v.vmName))?.ipv4?.[0];
      if (!ip) {
        q.problem = "查不到這一題主機的位址，請按「重建這一題」";
        return;
      }
      const alias = q.vms.find((x) => x.name === v.name).alias;
      hosts.push({ ip, alias, name: v.name, hostname: Object.keys(q.hostMap).find((h) => q.hostMap[h] === alias), vmName: v.vmName });
    }
    for (const h of hosts) {
      const r = await this.driver.execScript(h.vmName, examRenameScript(h.alias, hosts, ex.basePub));
      if (r.code !== 0) {
        console.error(`[${stamp()}] ${q.key}: 模擬考試設定主機名稱失敗：${(r.stderr || "").slice(-300)}`);
        q.problem = "設定這一題的主機失敗，請按「重建這一題」";
        return;
      }
    }
    for (const h of hosts) ex.hosts[h.alias] = h.ip;
    if (!(await this.#pushBaseHosts(ex))) {
      ex.baseProblem = "更新 base 的主機名稱表失敗，請按「重建 base」";
      return;
    }
    q.attached = true;
    q.prov = null; // 接上 base（考生可以作答）：之前的暫定分數一律作廢
    q.parked = false;
    q.problem = null;
    q.lost = false;
    q.waitRoom = false;
    await this.save();
  }

  // 讓第 i 題有一套開機中的練習機
  async #ensure(ex, i, { evict }) {
    const q = ex.questions[i];
    if (q.final) return;
    const lab = await this.loadLab(q.labId, this.#who(ex));
    if (q.rebuild) {
      q.rebuild = false;
      if (this.#held(q.key)) {
        await this.#waitIdle(q.key);
        await this.mgr.destroy(q.key, "模擬考試：重建這一題");
      }
      q.built = false;
      await this.#forget(ex, q);
    }
    if (this.mgr.busy.has(q.key) || this.mgr.reserved.has(q.key)) return; // 建立中
    // 建立途中失敗：自動重建（數字不變，考生還沒開始做），最多 2 次，之後請考生按「重建這一題」
    if (this.mgr.sessions[q.key]?.incomplete && (q.autoRebuilds || 0) < 2) {
      q.autoRebuilds = (q.autoRebuilds || 0) + 1;
      console.error(`[${stamp()}] ${q.key}: 模擬考試練習機建立沒有完成，自動重建（第 ${q.autoRebuilds} 次）`);
      await this.#waitIdle(q.key);
      await this.mgr.destroy(q.key, "模擬考試：建立沒有完成，自動重建");
      q.built = false;
      q.readyOnce = false;
      await this.#forget(ex, q);
    }
    if (this.mgr.sessions[q.key]) {
      const st = await this.mgr.refresh(q.key);
      if (st === "stopped") {
        // 閒置被關機、或記憶體不夠時被關機保留：開回來（位址可能變，要重新接上 base）。開機也要記憶體，不夠先騰別題
        if (!(await this.#roomFor(ex, i, lab))) return;
        await this.#wake(ex, i);
        q.attached = false;
        const up = this.mgr.sessions[q.key]?.stoppedAt === null;
        if (up) {
          q.prov = null; // 開回來考生就可能再改：暫定分數作廢，交卷時重批
          q.parked = false;
          q.waitRoom = false;
        }
        q.problem = up ? null : "這一題的練習機開不回來，請按「重建這一題」（會換一組數字從頭做）";
      }
      return;
    }
    q.attached = false;
    if (q.built && q.readyOnce && q.visitedAt && !q.lost) {
      // 建過、看過，練習機卻不見了（不是考生按重建）：補一套新的，請考生重做，補回期間暫停計時
      q.lost = true;
      q.notice = "這一題的練習機意外消失，已自動重建（數字可能不同），請重做這一題；補回期間計時已暫停。";
      console.error(`[${stamp()}] ${q.key}: 模擬考試練習機意外消失，自動補回`);
    }
    if (await this.#createWithRoom(ex, lab, i, evict)) {
      q.built = true;
      q.readyOnce = false;
      q.waitRoom = false;
      await this.save();
    } else if (i === ex.current && /記憶體/.test(q.problem || "")) q.waitRoom = true;
  }

  // 建立練習機（題目或 base）；記憶體或練習網段不夠時，evict＝true 就騰出別題再試。回傳 true＝開始建立了
  async #createWithRoom(ex, lab, i, evict) {
    const q = i >= 0 ? ex.questions[i] : null;
    const setProblem = (msg) => (q ? (q.problem = msg) : (ex.baseProblem = msg));
    for (let tries = 0; tries <= ex.questions.length; tries++) {
      if (!this.#alive(ex)) return false;
      let r;
      try {
        r = await this.mgr.create(lab, { random: true });
      } catch (err) {
        console.error(`[${stamp()}] ${lab.key}: 模擬考試建立練習機失敗：${err.message}`);
        setProblem("建立練習機失敗（讀不到主機狀態），請稍後按「重建」再試");
        return false;
      }
      if (r.ok && !r.queued) {
        setProblem(null);
        return true;
      }
      if (r.queued) {
        // 模擬考試不排隊：自己決定先騰出哪一題
        this.mgr.dequeue(lab.key, { pump: false });
        this.mgr.publish(lab.key, { state: "none", error: null });
      }
      if (!evict) return false;
      const victim = this.#victim(ex, i >= 0 ? i : ex.current, r.reason === "bridge"); // 建 base 時也不騰正在作答的這一題
      if (victim === null) {
        // 沒有可騰出的：如果有別題（或 base）正在建立，等它建好再試；否則就是主機真的不夠
        const building = [ex.baseKey, ...ex.questions.map((x) => x.key)].find((k) => k !== lab.key && (this.mgr.busy.has(k) || this.mgr.reserved.has(k)));
        if (building && (await this.#waitIdle(building, 15 * 60000, () => !this.#alive(ex)))) continue; // 交卷、放棄就不等
        setProblem(r.error || (r.reason === "bridge" ? "練習網段被其他練習佔用，暫時無法建立這一題" : "主機記憶體不夠，無法建立這一題"));
        await this.save();
        return false;
      }
      await this.#release(ex, victim);
    }
    return false;
  }

  // 選要騰出的題目：只選開著的（關機的不佔記憶體、也不佔練習網段）。
  // 先選「預先建好但還沒看過的」，再選最久沒回去的；要等練習網段時只選佔網段的題目。base 不在候選內
  #victim(ex, i, bridgeOnly) {
    const cands = ex.questions
      .map((q, j) => ({ q, j }))
      .filter(({ q, j }) => j !== i && !q.final && !(q.gradeHold > Date.now()) && this.mgr.sessions[q.key]?.stoppedAt === null && !this.mgr.busy.has(q.key) && (!bridgeOnly || this.mgr.sessions[q.key].bridge));
    if (!cands.length) return null;
    cands.sort((a, b) => (a.q.visitedAt ? 1 : 0) - (b.q.visitedAt ? 1 : 0) || (a.q.visitedAt || 0) - (b.q.visitedAt || 0));
    return cands[0].j;
  }

  // 把關機的第 i 題開回來之前：記憶體要夠（開機一樣要佔分配量），不夠就照騰空間的順序關掉別題。
  // 回傳 false＝騰不出來（目前這一題就標「等記憶體」並暫停計時，定期重試）
  async #roomFor(ex, i, lab) {
    const q = ex.questions[i];
    const need = lab.vms.reduce((a, v) => a + sizeMb(v.memory), 0);
    for (let t = 0; t <= ex.questions.length; t++) {
      const head = await this.mgr.memHeadroom?.().catch(() => null);
      if (head === null || head === undefined || head - this.mgr.heldMemMb() - need >= this.mgr.policy.memReserveMb) return true;
      // 先取消還在建、沒人看過的預建題（它的預留量也算在裡面），再考慮關掉看過的題目
      const pre = ex.questions.findIndex((x, k) => k !== i && !x.visitedAt && this.mgr.reserved.has(x.key));
      if (pre >= 0 && this.mgr.cancelBuild?.(ex.questions[pre].key)) {
        ex.questions[pre].built = false;
        await this.#waitIdle(ex.questions[pre].key, 5 * 60000, () => !this.#alive(ex));
        continue;
      }
      const v = this.#victim(ex, i, false);
      if (v === null) break;
      await this.#release(ex, v);
    }
    q.problem = "主機記憶體不夠，等其他程式釋出記憶體後自動開回這一題";
    if (i === ex.current) q.waitRoom = true;
    return false;
  }

  async #diskTight() {
    const disk = await this.driver.hostDiskAvailableMb?.().catch(() => null);
    return disk !== null && disk !== undefined && disk - (this.mgr.policy.diskReserveMb ?? 0) < PARK_DISK_MB;
  }

  // 騰出一題：沒看過的直接刪（之後再建）；看過的先批改出暫定分數、再關機保留（作答內容都在，回來時開機）。
  // 等關機完成才回去（呼叫端接著建新的，記憶體要真的放出來）。硬碟快不夠時才退回「批改定案後刪除」
  async #release(ex, j) {
    const q = ex.questions[j];
    await this.#forget(ex, q);
    if (!q.visitedAt) {
      console.log(`[${stamp()}] ${ex.owner}: 模擬考試記憶體不夠，先刪掉預先建好的第 ${j + 1} 題`);
      await this.mgr.destroy(q.key, "模擬考試：記憶體不夠，先刪掉預先建好的題目（之後再建）");
      q.built = false;
      return;
    }
    if (!(await this.#diskTight())) {
      console.log(`[${stamp()}] ${ex.owner}: 模擬考試記憶體不夠，第 ${j + 1} 題先批改（暫定）再關機保留`);
      await this.#grade(ex, j, { provisional: true });
      await this.mgr.halt(q.key, "模擬考試：主機記憶體不夠，這一題先關機保留（作答內容都在，回到這一題時自動開機）").catch((err) => console.error(`[${stamp()}] ${q.key}: 關機保留失敗：${err.message}`));
      if (this.mgr.sessions[q.key]?.stoppedAt === null) {
        q.prov = null; // 沒關成、機器還開著：考生之後還會改，暫定分數不能用
        q.gradeHold = Date.now() + 2 * 60000; // 關不掉（正在處理別的動作）：兩分鐘內不再選它
        console.error(`[${stamp()}] ${ex.owner}: 第 ${j + 1} 題關機保留失敗，先不動它`);
        return;
      }
      q.parked = true;
      await this.save();
      return;
    }
    console.log(`[${stamp()}] ${ex.owner}: 模擬考試記憶體不夠、主機硬碟也快不夠，第 ${j + 1} 題先批改定案再刪除`);
    await this.#grade(ex, j);
    if (!q.final) {
      q.gradeHold = Date.now() + 2 * 60000; // 批改進不去：先不刪、兩分鐘內不再選它
      console.error(`[${stamp()}] ${ex.owner}: 第 ${j + 1} 題批改時進不去練習機，先保留不刪`);
      return;
    }
    await this.mgr.destroy(q.key, "模擬考試：記憶體不夠，這一題已批改定案，刪除練習機");
    await this.save();
  }

  // 把關機的第 j 題開回來。要用練習網段、但網段被同一場考試的別題佔著時，先騰出那一題
  async #wake(ex, j) {
    const q = ex.questions[j];
    const s = this.mgr.sessions[q.key];
    if (!s || s.stoppedAt === null || this.mgr.busy.has(q.key)) return;
    for (let t = 0; s.bridge && this.mgr.bridgeHeld(q.key) && t < ex.questions.length; t++) {
      const v = this.#victim(ex, j, true);
      if (v === null) break;
      await this.#release(ex, v);
    }
    await this.mgr.start(q.key);
  }

  async #waitIdle(key, timeoutMs = 15 * 60000, stop = null) {
    const end = Date.now() + timeoutMs;
    while (Date.now() < end) {
      if (!this.mgr.busy.has(key) && !this.mgr.reserved.has(key)) return true;
      if (stop?.()) return false;
      await new Promise((r) => setTimeout(r, 300).unref()); // 後端關掉後，不要為了等這個讓程序結束不了
    }
    return false;
  }

  // 批改一題並定案。練習機關機了：有暫定分數（關機保留後沒再回去，內容沒變）就直接用，沒有才開機批改；批改失敗記 0 分並註明。
  // provisional：關機保留前的暫定批改——只把結果存成 q.prov，不定案（考生之後還能回來改）
  async #grade(ex, j, { last = false, provisional = false } = {}) {
    const q = ex.questions[j];
    if (q.final) return;
    if (this.mgr.service?.().down) await this.driver.waitService?.(3 * 60000);
    q.params = this.mgr.sessions[q.key]?.params || q.params || null;
    if (provisional) {
      const out = (await this.mgr.refresh(q.key)) === "ready" ? await this.verify(await this.loadLab(q.labId, this.#who(ex))) : null;
      q.prov = out ? { passed: out.passed, total: out.total, results: out.results, at: out.at } : null; // 進不去：交卷時開機再批
      return;
    }
    let out = null;
    let note = null;
    if (!q.visitedAt) {
      // 沒看過的題目（只是預先建好）不批改：未動過的練習機可能剛好通過某些步驟，不能給分
      note = "沒有作答";
    } else if (!q.readyOnce) {
      // 從來沒開好（交卷時還在建立、或建立失敗）：考生沒辦法作答，不等它
      note = "練習機還沒開好，沒有作答";
    } else if (this.mgr.sessions[q.key]) {
      await this.#waitIdle(q.key);
      let st = await this.mgr.refresh(q.key);
      if (st === "stopped" && q.prov) {
        out = q.prov; // 關機保留後沒再開過：內容沒變，暫定分數就是最後分數
      } else {
        if (st === "stopped") {
          await this.#wake(ex, j);
          st = await this.mgr.refresh(q.key);
        }
        if (st === "ready") out = await this.verify(await this.loadLab(q.labId, this.#who(ex)));
      }
      if (!out && !last) {
        // 進不去練習機（服務中斷、練習機太慢）：不是考生答錯，標成待批改，稍後重批
        q.pendingGrade = { since: q.pendingGrade?.since || Date.now(), tries: (q.pendingGrade?.tries || 0) + 1 };
        await this.save();
        return;
      }
      if (!out) note = "批改一直失敗（練習機沒有回應），這一題以 0 分計";
    } else {
      note = q.built ? "練習機已不存在，這一題以 0 分計" : "沒有作答";
    }
    q.result = out ? { passed: out.passed, total: out.total, results: out.results, at: out.at } : { passed: 0, total: q.steps, results: null, note };
    q.final = true;
    delete q.prov;
    delete q.pendingGrade;
  }

  async #finish(ex, reason) {
    // 改完一題就刪那一題：批改要把關機的題目開回來，不能讓改完的機器一直佔著記憶體與練習網段。
    // 還在處理中的（交卷時取消建立、正在收尾）不等它：成績先出來，最後再刪
    const later = [];
    const drop = async (key, note) => {
      if (!this.#held(key)) return;
      if (this.mgr.busy.has(key) || this.mgr.reserved.has(key)) return later.push([key, note]);
      await this.mgr.destroy(key, note).catch(() => {});
    };
    await drop(ex.baseKey, `模擬考試${reason}，刪除 base`); // 批改不需要 base
    // 開著的先改（改完就刪、放出記憶體），關機的放最後：沒有暫定分數的要開機批改，需要記憶體
    const parkedLast = (j) => (this.mgr.sessions[ex.questions[j].key]?.stoppedAt ? 1 : 0);
    const order = ex.questions.map((_, j) => j).sort((a, b) => parkedLast(a) - parkedLast(b) || a - b);
    // 先全部改一輪；進不去的（待批改）稍後重試，最多等 GRADE_RETRY_MS，最後一次還不行才以 0 分計
    const end = Date.now() + GRADE_RETRY_MS;
    for (let round = 0; ; round++) {
      const last = Date.now() >= end && !this.mgr.service?.().down; // 服務中斷期間不算進等待上限
      for (const j of order) {
        if (this.exams.get(ex.owner) !== ex) return; // 批改途中按了放棄：交給放棄流程刪機
        if (ex.questions[j].final) continue;
        await this.#grade(ex, j, { last });
        if (ex.questions[j].final) await drop(ex.questions[j].key, `模擬考試${reason}，這一題批改完成，刪除練習機`);
        await this.save();
      }
      if (ex.questions.every((q) => q.final)) break;
      console.log(`[${stamp()}] ${ex.owner}: 有題目待批改（進不去練習機），${Math.round(GRADE_WAIT_MS / 1000)} 秒後重試`);
      await new Promise((r) => setTimeout(r, GRADE_WAIT_MS));
    }
    if (later.length) this.cleaning.add(ex.owner); // 設成考完之前就擋：延後刪除完成前不能開新的一場（base 名稱相同）
    ex.summary = summarize(ex.questions);
    // 正式版考完（不含放棄）才記：最近 3 場的成績與出題紀錄（出題規則用前 2 場）。
    // 先記再標成「已考完」：頁面看到考完時，入口頁的歷史成績一定已經有這一場
    if (KINDS[ex.kind]?.rotate) {
      try {
        const rec = {
          at: Date.now(), // 和 finishedAt 差不到 1 秒
          startedAt: ex.startedAt,
          kind: ex.kind,
          label: KINDS[ex.kind].label,
          reason: ex.reason || null,
          summary: ex.summary,
          questions: ex.questions.map((q) => ({ labId: q.labId, title: q.title, domain: q.domain, competency: q.competency, host: q.host, result: q.result ? { passed: q.result.passed, total: q.result.total, note: q.result.note || null } : null, ...reviewOf(q, q.params) })),
        };
        // 舊格式（seen 清單）不沿用；同一場已經記過（記完還沒存好考試狀態就重啟、重批一次）就換掉
        const old = this.historyOf(ex.owner).filter((h) => h.startedAt !== ex.startedAt);
        this.history[ex.owner] = { exams: [rec, ...old].slice(0, HISTORY_KEEP) };
        await this.saveHistory();
      } catch (err) {
        console.error(`[${stamp()}] ${ex.owner}: 記錄成績失敗：${err.message}`);
      }
    }
    ex.state = "finished";
    ex.finishedAt = Date.now();
    console.log(`[${stamp()}] ${ex.owner}: 模擬考試批改完成，${ex.summary.percent}%（${ex.summary.pass ? "及格" : "未及格"}）`);
    await this.save();
    if (later.length) {
      try {
        for (const [key, note] of later) {
          await this.#waitIdle(key);
          await this.mgr.destroy(key, note).catch(() => {});
        }
      } finally {
        this.cleaning.delete(ex.owner);
      }
    }
  }
}

/** 總分與各領域得分：每題分數＝通過步驟／總步驟；總分＝各題平均（百分比，四捨五入） */
export function summarize(questions) {
  const frac = (q) => (q.result && q.result.total ? q.result.passed / q.result.total : 0);
  const pct = (qs) => (qs.length ? Math.round((qs.reduce((a, q) => a + frac(q), 0) / qs.length) * 100) : 0);
  const domains = Object.keys(DOMAIN_WEIGHTS)
    .map((d) => {
      const qs = questions.filter((q) => q.domain === d);
      return { domain: d, count: qs.length, percent: pct(qs) };
    })
    .filter((d) => d.count);
  const percent = pct(questions);
  return { percent, pass: percent >= PASS_PERCENT, full: questions.filter((q) => frac(q) === 1).length, count: questions.length, domains };
}
