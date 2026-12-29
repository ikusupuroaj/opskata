// 練習環境的生命週期：建立、開關機、刪除，以及保護主機資源的自動規則。
// 規則（時間可用環境變數調整，單位見下方 POLICY）：
//   1. 開機前檢查記憶體：這一題所有 VM 的記憶體加總＋保留量，必須小於主機可用記憶體。
//   2. 閒置自動關機：終端機沒打字、沒按驗證超過 idle 分鐘 → 關機（資料保留，可再開機繼續）。
//   3. 最長連續開機：開機超過 maxRun 分鐘 → 關機。
//   4. 關機後自動刪除：關機超過 deleteAfterStop 分鐘 → 刪除。
//   5. 離開頁面自動刪除：這一題沒有任何頁面連著超過 leaveGrace 秒 → 刪除。
//   6. 定期盤點（後端啟動時立刻一次）：lpvm- 開頭但沒有紀錄的 VM 是孤兒，直接刪除；
//      有紀錄但沒有頁面連著的，進入「離開頁面」倒數。
//      例外：狀態檔讀不懂（損壞）時，不信任「沒有紀錄」這件事，孤兒一律不刪，只寫警告。
//   規則 5 在 VM 已關機時同樣適用，所以規則 4 只在頁面一直開著的情況下才會用到。
//   7. 後端重啟後的寬限：重啟後 restartGrace 秒內，「離開頁面」倒數至少等到寬限結束，
//      讓學員重新整理頁面就能接著做（品質標準：重啟後 10 分鐘內回來可以接著做）。
//   8. 開機前檢查硬碟：這一題所有 VM 的磁碟加總＋保留量，必須小於 Multipass 所在硬碟的可用空間。
//      記憶體與硬碟都會扣掉「其他正在建立中的題目」已預留的量，同時按兩題不會一起通過檢查。
//      注意：預留在「就緒」時釋放，之後以主機實際可用量為準；練習機開好後用量還會慢慢長，
//      所以保留量（memReserveMb、diskReserveMb）要留得夠，不能設成 0。
import fs from "node:fs/promises";
import path from "node:path";
import { drawParams, renderText, NAME_RE, VALUE_RE } from "./params.js";
import { sizeMb, launchDiskMb, launchOptions, imageLabel, provision, rebootAll, finalizeCloudInit } from "./labenv.js";

const num = (k, d) => (process.env[k] ? Number(process.env[k]) : d);
export const POLICY = {
  idleMin: num("LAB_IDLE_MIN", 30),
  maxRunMin: num("LAB_MAX_RUN_MIN", 120),
  deleteAfterStopMin: num("LAB_DELETE_AFTER_STOP_MIN", 480),
  leaveGraceSec: num("LAB_LEAVE_GRACE_SEC", 120),
  memReserveMb: num("LAB_MEM_RESERVE_MB", 3072),
  sweepSec: num("LAB_SWEEP_SEC", 30),
  restartGraceSec: num("LAB_RESTART_GRACE_SEC", 600),
  diskReserveMb: num("LAB_DISK_RESERVE_MB", 5120), // Multipass 在硬碟滿的時候寫設定檔可能崩潰，留寬一點
  watchSec: num("LAB_WATCH_SEC", 15), // 多久看一次主機記憶體壓力
};
const LIST_TTL_MS = 5000; // 查 Multipass 清單的短暫快取：頁面輪詢、終端機、驗收同時來時只問一次（少問，Multipass 比較不會當）
// 出問題時給使用者的處理方式：共用模式找講師；個人模式（自己就是管理員）直接給指令
const SHARED = process.env.OPSKATA_MODE === "shared";
export const HELP = {
  retry: SHARED ? "若一直失敗，請聯絡講師。" : "若一直失敗，請在主機執行 sudo opskata status 看看哪裡有問題。",
  service: SHARED
    ? "練習機服務（Multipass）沒有回應，系統正在自動恢復；超過 3 分鐘仍沒恢復，請聯絡講師。"
    : "練習機服務（Multipass）沒有回應，系統正在自動恢復；超過 3 分鐘仍沒恢復，請在主機執行：sudo snap restart multipass",
  config: SHARED ? "請聯絡講師" : "請回報這一題的名稱",
};

const MIN = 60 * 1000;
export { sizeMb };
const stamp = () => new Date().toISOString();
const isTime = (x) => typeof x === "number" && Number.isFinite(x);
// 一筆練習紀錄的合法形狀；不合法就把整個狀態檔視為損壞
function validSession(s) {
  return (
    s && typeof s === "object" &&
    Array.isArray(s.vms) && s.vms.length > 0 && s.vms.every((n) => typeof n === "string" && n.startsWith("lpvm-")) &&
    isTime(s.createdAt) && isTime(s.runningSince) && isTime(s.lastActivity) &&
    (s.stoppedAt === null || isTime(s.stoppedAt)) &&
    // 最近一次批改結果（舊紀錄沒有這一欄）
    (s.results === undefined || s.results === null || (typeof s.results === "object" && !Array.isArray(s.results) && typeof s.results.passed === "number" && s.results.results && typeof s.results.results === "object")) &&
    // 可變數字（舊紀錄沒有這一欄）：值只能是安全字元，會被帶進 shell
    // 誰開的（多人共用主機；舊紀錄沒有這幾欄）
    ["owner", "ip", "labId"].every((k) => s[k] === undefined || s[k] === null || typeof s[k] === "string") &&
    (s.bridge === undefined || typeof s.bridge === "boolean") &&
    (s.params === undefined || (s.params && typeof s.params === "object" && !Array.isArray(s.params) && Object.entries(s.params).every(([k, v]) => NAME_RE.test(k) && typeof v === "string" && VALUE_RE.test(v))))
  );
}

export class LabManager {
  /**
   * @param {string} stateFile 狀態檔路徑
   * @param {(id:string)=>Promise<object|null>} loadLab 讀題目（含 vms[].vmName）
   * @param {object} driver 環境驅動（介面見 drivers/multipass.js）
   * @param {object} [policy] 自動規則，預設 POLICY
   */
  constructor(stateFile, loadLab, driver, policy = POLICY) {
    this.stateFile = stateFile;
    this.loadLab = loadLab;
    this.driver = driver;
    this.policy = policy;
    // 以下的 id／key 都是「一個人的一題」：網站傳進來的 lab.key（使用者代號-題目代號）；沒有 key 時用題目代號（測試與舊紀錄）
    this.sessions = {}; // key -> { vms, createdAt, runningSince, lastActivity, stoppedAt, note, owner, ip, labId, bridge }
    this.live = new Map(); // key -> { state, log, listeners:Set, results, error, leaveTimer }
    this.busy = new Set();
    this.stateTrusted = true; // 狀態檔損壞時為 false：盤點不刪孤兒
    this._saveChain = Promise.resolve();
    this._sweeping = false;
    this._timers = new Set();
    this.startedAt = Date.now(); // 後端啟動時間：重啟寬限從這裡算
    this.reserved = new Map(); // key -> { memMb, diskMb, owner, ip, labId, bridge }：建立中、還沒真的佔用的資源
    this._list = null; // { at, promise }：Multipass 清單快取
    this.cancels = new Set(); // 要中途取消的建立（模擬考試換題、交卷）：建立流程在下一個段落檢查到就停、刪掉已建的機器
    this.queue = []; // 排隊的練習：[{ id, lab, random, since, reason }]，先到先建；只存在記憶體，後端重啟就清空
    // reason："memory"＝等記憶體（排頭等不到，後面的人也一起等）；"bridge"＝等練習網段（見 bridgeHeld）
    this._pumping = false;
    this.keep = () => false; // 回傳 true 的練習不套用「離開頁面自動刪除」（模擬考試的練習機，見 exam.js）
    this.pressure = "ok"; // 主機記憶體：ok｜tight（停止預建）｜critical（關閒置練習機）
    this.memInfo = null; // 最近一次看到的主機記憶體概況
    this.recoverHooks = new Set(); // Multipass 從中斷恢復後要做的事（exam.js 也會掛）
    this._unRecover = driver.onRecover?.(() => this.#onRecover());
  }

  /** Multipass 服務狀態（驅動沒提供時當成正常） */
  service() {
    const h = this.driver.serviceHealth?.() ?? { down: false, since: null };
    return { down: !!h.down, since: h.since ?? null };
  }

  // Multipass 恢復：清掉快取、把原本開著卻停掉的練習機開回來（崩潰時 qemu 可能被連帶結束）
  async #onRecover(tries = 0) {
    this.invalidateList();
    const list = await this.listVms({ fresh: true }).catch(() => null);
    const again = () => {
      if (tries >= 40) return; // 最多約 10 分鐘
      const t = setTimeout(() => this.#onRecover(tries + 1).catch(() => {}), (this.policy.recoverRetrySec ?? 15) * 1000);
      t.unref?.();
    };
    // 還有指令在跑或機器在開機：拿到的是記住的狀態，看不出哪台停了，稍後再看
    if (!list || list.stale) {
      again();
      if (tries > 0) return;
    }
    let unsettled = false;
    for (const [id, s] of Object.entries(this.sessions)) {
      if (this.busy.has(id)) continue;
      const states = s.vms.map((n) => list?.find((v) => v.name === n)?.state);
      if (list && !list.stale && s.stoppedAt === null && !s.incomplete && states.some((x) => x === "Stopped" || x === "Suspended")) {
        console.log(`[${stamp()}] ${id}: Multipass 恢復後發現練習機停了，自動開機`);
        this.log(id, "練習機服務恢復，重新開機中…");
        this.background(this.start(id), id);
      } else {
        // Multipass 自己正在把機器開回來（Starting 等）：這一刻的狀態是「處理中」，之後要再看一次，否則頁面一直停在處理中
        if (list && !list.stale && s.stoppedAt === null && states.some((x) => x !== "Running")) unsettled = true;
        this.background(this.safeRefresh(id), null);
      }
    }
    if (unsettled && list && !list.stale) again();
    for (const cb of this.recoverHooks) this.background(Promise.resolve().then(cb), null);
    this.pumpQueue();
  }

  // ---------- 主機記憶體壓力 ----------
  // 可用量要扣掉「練習機分配了但還沒用到」的部分（committedMb）：練習機跑久了會長到分配的大小。
  async memHeadroom() {
    const m = this.driver.hostMem ? await this.driver.hostMem() : null;
    if (m) {
      this.memInfo = m;
      return m.availMb === null ? null : m.availMb - (m.committedMb || 0);
    }
    return this.driver.hostMemAvailableMb();
  }
  // 建立中的練習預留的記憶體。已經開出來的機器，它的分配量已算在「可用量」與「還會再長」裡，不要重複扣
  heldMemMb() {
    const started = new Map((this.driver.vmMemory?.() || []).map((v) => [v.name, v.allocMb || 0]));
    let held = 0;
    for (const r of this.reserved.values()) held += Math.max(0, r.memMb - (r.vms || []).reduce((a, n) => a + (started.get(n) || 0), 0));
    return held;
  }
  async watchResources() {
    if (!this.driver.hostMem) return;
    const m = await this.driver.hostMem().catch(() => null);
    if (!m || m.availMb === null) return;
    this.memInfo = m;
    const P = this.policy;
    const head = m.availMb - (m.committedMb || 0);
    let level = "ok";
    if ((m.psiSome ?? 0) >= 10 || head < P.memReserveMb) level = "tight";
    if ((m.psiFull ?? 0) >= 10 || m.availMb < P.memReserveMb / 3) level = "critical";
    if (level !== this.pressure) {
      console.log(`[${stamp()}] 主機記憶體：${{ ok: "正常", tight: "吃緊（暫停預先建立）", critical: "嚴重不足（關閉閒置練習機）" }[level]}；可用 ${m.availMb} MB、練習機還會再長 ${m.committedMb || 0} MB、壓力 ${m.psiSome ?? "-"}%/${m.psiFull ?? "-"}%`);
      this.pressure = level;
    }
    if (level !== "critical") return;
    // 一次關一個：閒置最久、不是模擬考試、沒在處理中的練習機
    const victim = Object.entries(this.sessions)
      .filter(([id, s]) => s.stoppedAt === null && !this.busy.has(id) && !this.keep(id))
      .sort(([, a], [, b]) => a.lastActivity - b.lastActivity)[0];
    if (victim) await this.halt(victim[0], "主機記憶體嚴重不足，已自動關機（資料保留，可以再開機繼續）").catch(() => {});
  }

  // ---------- 查 Multipass 清單（短暫快取，同時多個請求只問一次） ----------
  listVms({ fresh = false } = {}) {
    const c = this._list;
    if (!fresh && c && (c.pending || Date.now() - c.at < LIST_TTL_MS)) return c.promise;
    const entry = { at: Date.now(), pending: true };
    entry.promise = Promise.resolve(this.driver.listLabVms())
      .then((list) => {
        entry.pending = false;
        entry.at = Date.now();
        if (!list && this._list === entry) this._list = null; // 讀不到不快取
        return list;
      })
      .catch((err) => {
        if (this._list === entry) this._list = null;
        throw err;
      });
    this._list = entry;
    return entry.promise;
  }
  invalidateList() {
    this._list = null;
  }

  // ---------- 狀態存檔 ----------
  async load() {
    let raw;
    try {
      raw = await fs.readFile(this.stateFile, "utf8");
    } catch (err) {
      if (err.code !== "ENOENT") throw err; // 讀不到（權限等）就讓啟動失敗，不要當成空的
      this.sessions = {};
      return;
    }
    try {
      const data = JSON.parse(raw);
      if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error("格式不是物件");
      for (const [id, s] of Object.entries(data)) {
        if (!validSession(s)) throw new Error(`紀錄 ${id} 格式不對`);
      }
      this.sessions = data;
      // 批改結果跟著紀錄保存：後端重啟後頁面仍看得到上次的成績
      for (const [id, s] of Object.entries(data)) if (s.results) this.liveOf(id).results = s.results;
      // 升級前的紀錄沒有 bridge 欄位：照題目補上，否則舊的網路題不會被算成佔著練習網段
      for (const [id, s] of Object.entries(data)) {
        if (s.bridge !== undefined) continue;
        const lab = await this.loadLab(s.labId ?? id).catch(() => null);
        s.bridge = !!lab?.vms?.some((v) => v.nics);
      }
    } catch (err) {
      const bad = `${this.stateFile}.corrupt-${Date.now()}`;
      // 改名失敗就讓啟動失敗：否則下一次存檔會蓋掉壞檔，證據消失
      await fs.rename(this.stateFile, bad);
      this.sessions = {};
      this.stateTrusted = false;
      console.error(`[${stamp()}] 狀態檔損壞（${err.message}），已改名保存為 ${bad}。本次執行期間不自動刪除沒有紀錄的練習機，請人工檢查 multipass list。`);
    }
  }

  // 依序寫入（不會兩次同時寫），先寫暫存檔再改名，寫到一半中斷也不會留下壞檔。
  save() {
    const run = async () => {
      await fs.mkdir(path.dirname(this.stateFile), { recursive: true });
      const tmp = `${this.stateFile}.tmp-${process.pid}`;
      await fs.writeFile(tmp, JSON.stringify(this.sessions, null, 2));
      await fs.rename(tmp, this.stateFile);
    };
    const p = this._saveChain.then(run, run);
    this._saveChain = p.catch((err) => console.error(`[${stamp()}] 狀態存檔失敗：${err.message}`));
    return p;
  }

  // ---------- 對頁面推送 ----------
  liveOf(id) {
    if (!this.live.has(id)) this.live.set(id, { state: "unknown", log: [], listeners: new Set(), results: null, error: null, leaveTimer: null });
    return this.live.get(id);
  }
  snapshot(id) {
    const l = this.liveOf(id);
    const s = this.sessions[id];
    return {
      state: l.state,
      log: l.log.slice(-30),
      error: l.error,
      results: l.results,
      note: s?.note || null,
      // 這次抽到的可變數字，頁面用它把題目文字填好。建立中先給新抽的值，避免畫面先閃過舊值
      params: l.pending?.params || s?.params || null,
      random: l.pending ? l.pending.random : (s?.random ?? false),
      policy: this.policy,
      queue: this.queueInfo(id),
      service: this.service(), // Multipass 中斷時頁面顯示「恢復中」
      help: HELP.service,
      times: s ? { createdAt: s.createdAt, runningSince: s.runningSince, lastActivity: s.lastActivity, stoppedAt: s.stoppedAt } : null,
      now: Date.now(),
    };
  }
  publish(id, patch = {}) {
    const l = this.liveOf(id);
    Object.assign(l, patch);
    const msg = `data: ${JSON.stringify(this.snapshot(id))}\n\n`;
    for (const res of l.listeners) {
      try {
        res.write(msg);
      } catch {
        /* 連線已斷，detach 會清掉 */
      }
    }
    if (patch.state && patch.state !== "ready") this.onUnready?.(id); // 重開機、關機、刪除：原本的終端機都失效
  }
  log(id, line) {
    const l = this.liveOf(id);
    if (l.log[l.log.length - 1] === line) return;
    l.log.push(line);
    if (l.log.length > 200) l.log.shift();
    this.publish(id);
  }

  // ---------- 頁面連線（用來判斷「離開頁面」） ----------
  attach(id, res) {
    const l = this.liveOf(id);
    l.listeners.add(res);
    if (l.leaveTimer) {
      clearTimeout(l.leaveTimer);
      this._timers.delete(l.leaveTimer);
      l.leaveTimer = null;
    }
    res.write(`data: ${JSON.stringify(this.snapshot(id))}\n\n`);
  }
  detach(id, res) {
    const l = this.liveOf(id);
    l.listeners.delete(res);
    if (l.listeners.size === 0 && (this.sessions[id] || this.queuePos(id) >= 0)) this.scheduleLeave(id);
  }
  scheduleLeave(id) {
    const l = this.liveOf(id);
    if (l.leaveTimer || this.keep(id)) return;
    const graceEnd = this.startedAt + (this.policy.restartGraceSec ?? 0) * 1000;
    const delay = Math.max(this.policy.leaveGraceSec * 1000, graceEnd - Date.now());
    const t = setTimeout(() => {
      this._timers.delete(t);
      l.leaveTimer = null;
      if (l.listeners.size === 0 && !this.keep(id) && (this.sessions[id] || this.queuePos(id) >= 0)) this.background(this.destroy(id, "已離開練習頁面，自動刪除"), id);
    }, delay);
    l.leaveTimer = t;
    this._timers.add(t);
  }

  touch(id) {
    const s = this.sessions[id];
    if (s && s.stoppedAt === null) {
      s.lastActivity = Date.now();
      this.saveSoon();
    }
  }
  saveSoon() {
    if (this._saveTimer) return;
    this._saveTimer = setTimeout(() => {
      this._saveTimer = null;
      this.save().catch(() => {});
    }, 2000);
  }

  // 背景動作的統一收尾：錯誤只寫紀錄並推給頁面，不讓程序當掉
  background(promise, id) {
    return Promise.resolve(promise).catch((err) => {
      console.error(`[${stamp()}] ${id ?? "-"}: ${err.stack || err.message}`);
      if (id) this.publish(id, { state: "error", error: this.service().down ? HELP.service : "練習環境操作失敗，請按「重新建立」再試一次" });
    });
  }

  // ---------- 狀態查詢 ----------
  async refresh(id) {
    const l = this.liveOf(id);
    if (this.busy.has(id)) return l.state;
    const s = this.sessions[id];
    if (!s) {
      if (this.queuePos(id) >= 0) return l.state; // 排隊中：狀態由排隊流程管
      if (l.state !== "error") this.publish(id, { state: "none" });
      return this.liveOf(id).state;
    }
    const list = await this.listVms();
    if (!list) {
      this.publish(id); // 讀不到，維持原狀（Multipass 中斷時頁面會顯示恢復中）
      return l.state;
    }
    const states = s.vms.map((n) => list.find((v) => v.name === n)?.state);
    let state;
    // 建立沒跑完（中途失敗）：機器可能開著，但初始設定、練習磁碟不完整，不能當成可用
    if (s.incomplete) {
      this.publish(id, { state: "error", error: l.error || `建立沒有完成，請按「重新建立」。${HELP.retry}` });
      return "error";
    }
    if (states.every((x) => x === "Running")) state = "ready";
    else if (states.every((x) => x === "Stopped" || x === "Suspended")) state = "stopped";
    else if (states.some((x) => x === undefined)) state = "error";
    else state = "busy";
    this.publish(id, { state, error: state === "error" ? "練習機不完整，請重建" : l.error });
    return state;
  }

  // ---------- 建立 ----------
  /** @param {{random?:boolean}} [opts] random：隨機出題；否則用題目的預設值（固定練習） */
  async create(lab, { random = false, fromQueue = false } = {}) {
    const id = lab.key ?? lab.id;
    if (!fromQueue && this.queuePos(id) >= 0) return { ok: true, queued: true }; // 已在排隊，不重複排
    if (this.busy.has(id)) return { ok: false, code: 409, error: "這個練習正在處理中" };
    this.busy.add(id); // 先佔住，避免連按兩次跑出兩個建立流程
    this.cancels.delete(id); // 新的一次建立：上一次留下的取消登記不算數

    let availMb, needMb, diskMb, needDiskMb, params;
    try {
      params = drawParams(lab.params, { random });
      needMb = lab.vms.reduce((a, v) => a + sizeMb(v.memory), 0);
      needDiskMb = lab.vms.reduce((a, v) => a + (v.disk ? launchDiskMb(v) : 0), 0); // 含練習磁碟
      availMb = await this.memHeadroom();
      diskMb = this.driver.hostDiskAvailableMb ? await this.driver.hostDiskAvailableMb() : null;
    } catch (err) {
      this.busy.delete(id);
      // 從排隊叫起時出錯：題目本身的問題（例如可變數字設定錯）每次都會錯，移出隊伍避免卡住後面的人；
      // 讀不到主機記憶體這類暫時性錯誤則留著，下次再試
      if (fromQueue && params === undefined) {
        this.dequeue(id, { pump: false });
        this.publish(id, { state: "none", error: `這一題的設定有問題，無法建立，${HELP.config}` });
        return { ok: false, code: 500, error: err.message };
      }
      throw err;
    }
    // 等主機回報的期間，使用者可能已經取消排隊或離開頁面：不要再建
    if (fromQueue && this.queuePos(id) < 0) {
      this.busy.delete(id);
      return { ok: false, code: 409, error: "已取消排隊" };
    }
    // 其他題目正在建立、還沒真的佔用的量，先扣掉
    let heldMem = this.heldMemMb(), heldDisk = 0;
    for (const r of this.reserved.values()) heldDisk += r.diskMb;
    // 重建時舊 VM 會先刪掉，它佔的記憶體與硬碟可以算回來
    const rebuilding = !!this.sessions[id];
    const refuse = (msg) => {
      this.busy.delete(id);
      if (fromQueue) this.dequeue(id);
      this.publish(id, { state: rebuilding ? this.liveOf(id).state : "none", error: msg });
      return { ok: false, code: 507, error: msg };
    };
    // 排隊：只有「新建」而且有別的練習開著（關掉它們就可能夠用）才排；重建或等了也不會變多就直接拒絕
    const canWait = !rebuilding && this.othersRunning(id) > 0;
    const wait = (reason = "memory") => {
      this.busy.delete(id);
      if (!fromQueue) {
        this.queue.push({ id, lab, random, since: Date.now(), reason });
        console.log(`[${stamp()}] ${id}: ${reason === "bridge" ? "練習網段有人在用" : "主機記憶體不夠"}，排隊（第 ${this.queue.length} 位）`);
        this.publishQueue();
      } else {
        const q = this.queue[this.queuePos(id)];
        if (q && q.reason !== reason) {
          q.reason = reason;
          this.publishQueue();
        }
      }
      return { ok: true, queued: true, reason };
    };
    // 練習網段（額外網卡接的主機橋接網路）全主機只有一個：兩組網路題設成同一個 IP 會互相干擾、驗收打到別人的機器，
    // 所以同一時間只給一組用（不分題目），其他人排隊。題目的網段數字固定，無法靠錯開數字解決。
    const bridge = lab.vms.some((v) => v.nics);
    if (bridge && this.bridgeHeld(id)) return wait("bridge");
    // 前面有人在等、而且等得到：先到先建。只在等練習網段的人，不擋後面不用網段的人
    if (!fromQueue && canWait && this.queue.some((q) => q.reason !== "bridge" || bridge)) return wait(bridge && !this.queue.some((q) => q.reason !== "bridge") ? "bridge" : "memory");
    if (availMb !== null && availMb - heldMem + (rebuilding ? needMb : 0) - needMb < this.policy.memReserveMb) {
      if (canWait) return wait();
      return refuse(`主機記憶體不足：這一題需要 ${needMb} MB，主機可用 ${availMb - heldMem} MB（已扣掉開著的練習機還會再用到的量），必須保留 ${this.policy.memReserveMb} MB 給主機本身。請先刪除其他練習或關閉不用的程式。`);
    }
    const diskReserve = this.policy.diskReserveMb ?? 0;
    // 硬碟不把舊機器算回來：映像檔是寫入才長大，舊機器實際佔的通常比設定量少，算回來會高估
    if (diskMb !== null && diskMb - heldDisk - needDiskMb < diskReserve) {
      return refuse(`主機硬碟空間不足：這一題最多需要 ${needDiskMb} MB，可用 ${diskMb - heldDisk} MB，必須保留 ${diskReserve} MB。請先刪除其他練習，或請管理員清出硬碟空間。`);
    }
    this.reserved.set(id, { memMb: needMb, diskMb: needDiskMb, vms: lab.vms.map((v) => v.vmName), owner: lab.owner ?? null, ip: lab.ip ?? null, labId: lab.id, bridge });
    if (fromQueue) {
      this.dequeue(id, { pump: false });
      console.log(`[${stamp()}] ${id}: 輪到了，開始建立`);
    }

    this.liveOf(id).log = [];
    this.liveOf(id).pending = { params, random };
    this.publish(id, { state: "creating", error: null, results: null });
    this.background(this.#build(lab, params, random), null);
    return { ok: true };
  }

  // 題目的 cloud-init 填好可變數字後的內容（字串；驅動從標準輸入交給 Multipass，不寫暫存檔）
  async #renderCloudInit(lab, v, params) {
    const src = await fs.readFile(path.join(lab.dir, v.cloudInit), "utf8");
    return finalizeCloudInit(renderText(src, params));
  }

  // 建立；中途遇到 Multipass 中斷（崩潰）就等它恢復、從頭再建一次（最多 2 次），不讓使用者看到失敗
  async #build(lab, params = {}, random = false) {
    const id = lab.key ?? lab.id;
    for (let attempt = 1; ; attempt++) {
      try {
        await this.#buildOnce(lab, params, random);
        return;
      } catch (err) {
        for (const v of lab.vms) this.driver.settle?.(v.vmName); // 放棄這一輪：解除「開機中」，盤點不要停擺
        if (err.cancelled) return this.#cancelled(lab);
        this.cancels.delete(id); // 照一般錯誤失敗：之前登記的取消作廢，不能留到下一次同名建立
        const down = this.service().down || /multipass socket/i.test(err.message);
        if (down && attempt <= 2) {
          console.error(`[${stamp()}] ${id}: 建立途中 Multipass 中斷（${err.message}），等待恢復後重建（第 ${attempt} 次）`);
          this.log(id, "練習機服務（Multipass）暫時中斷，等它恢復後自動重新建立…");
          this.publish(id, { state: "creating", error: null });
          if (await (this.driver.waitService?.(5 * 60 * 1000) ?? Promise.resolve(true))) continue;
        }
        this.reserved.delete(id);
        this.invalidateList();
        this.busy.delete(id);
        this.liveOf(id).pending = null;
        console.error(`[${stamp()}] ${id}: 建立失敗：${err.message}`);
        this.log(id, "錯誤：" + err.message);
        this.publish(id, { state: "error", error: this.service().down ? HELP.service : `建立練習機失敗，請按「重新建立」再試一次。${HELP.retry}` });
        this.pumpQueue(); // 預留的記憶體放出來了
        return;
      }
    }
  }

  // 建立途中被取消：刪掉已經建出來的機器、放出預留的資源。刪不掉的留著「建一半」的紀錄，之後照一般規則清
  async #cancelled(lab) {
    const id = lab.key ?? lab.id;
    this.cancels.delete(id);
    this.log(id, "已取消建立");
    let left = false;
    for (const v of lab.vms) {
      try {
        const r = await this.driver.remove(v.vmName);
        // 真驅動失敗時回傳結束碼、不丟錯；還沒建到的機器 Multipass 會回「不存在」，等於已經刪掉（2026-12-08 主機實測）
        if (r && r.code !== 0 && !/does not exist/i.test(r.stderr || "")) throw new Error((r.stderr || "").trim() || `結束碼 ${r.code}`);
      } catch (err) {
        left = true;
        console.error(`[${stamp()}] ${id}: 取消建立時刪除 ${v.vmName} 失敗：${err.message}`);
      }
    }
    if (!left) delete this.sessions[id];
    await this.save().catch(() => {});
    this.reserved.delete(id);
    this.invalidateList();
    this.busy.delete(id);
    this.liveOf(id).pending = null;
    console.log(`[${stamp()}] ${id}: 取消建立`);
    this.publish(id, { state: left ? "error" : "none", error: null });
    this.pumpQueue();
  }
  #checkCancel(id) {
    if (!this.cancels.has(id)) return;
    const err = new Error("已取消建立");
    err.cancelled = true;
    throw err;
  }
  /** 取消還在建立的練習（不等它建完）。回傳 true＝正在建立、已登記取消；排隊中的直接移出。 */
  cancelBuild(id) {
    if (this.dequeue(id)) {
      this.publish(id, { state: "none", error: null });
      return true;
    }
    if (!this.reserved.has(id)) return false;
    if (this.sessions[id] && !this.sessions[id].incomplete) return false; // 已經建完、正在收尾：來不及取消
    this.cancels.add(id);
    return true;
  }
  /** 撤回還沒生效的取消（例如考生又回到那一題）。回傳 true＝撤回了，建立照常進行。 */
  uncancel(id) {
    return this.cancels.delete(id);
  }

  async #buildOnce(lab, params, random) {
    const id = lab.key ?? lab.id;
    {
      this.#checkCancel(id);
      if (this.sessions[id]) {
        this.log(id, "刪除舊的練習機…");
        for (const n of this.sessions[id].vms) await this.driver.remove(n);
        delete this.sessions[id];
        await this.save();
      }
      // 同名練習機已存在卻沒有紀錄（例如狀態檔曾損壞）：可信時先刪掉，不可信時請人工處理
      const existing = await this.listVms({ fresh: true });
      const clash = (existing || []).filter((v) => lab.vms.some((x) => x.vmName === v.name));
      if (clash.length && !this.stateTrusted) throw new Error(`主機上已有同名練習機（${clash.map((v) => v.name).join("、")}），狀態檔曾損壞，請管理員確認後手動刪除`);
      for (const v of clash) await this.driver.remove(v.name);
      const now = Date.now();
      this.sessions[id] = { vms: lab.vms.map((v) => v.vmName), createdAt: now, runningSince: now, lastActivity: now, stoppedAt: null, note: null, params, random, owner: lab.owner ?? null, ip: lab.ip ?? null, labId: lab.id, bridge: lab.vms.some((v) => v.nics), incomplete: true };
      this.liveOf(id).pending = null;
      await this.save();
      for (const v of lab.vms) {
        const extra = [v.disks?.length ? `${v.disks.length} 顆練習磁碟` : "", v.nics ? `${v.nics} 張額外網卡` : ""].filter(Boolean).join("、");
        this.log(id, `建立 ${v.vmName}（${imageLabel(v.image)}，${v.cpus} CPU／${v.memory}${extra ? "，" + extra : ""}）…第一次需要下載映像，可能要 10 分鐘左右，之後約 1 分鐘`);
        this.#checkCancel(id);
        const r = await this.driver.launch(v.vmName, launchOptions(v, await this.#renderCloudInit(lab, v, params)), (line) => this.log(id, line));
        if (r.code !== 0) throw new Error(r.stderr.trim() || `${v.vmName} 建立失敗`);
      }
      for (const v of lab.vms) {
        this.#checkCancel(id);
        this.log(id, `等待 ${v.vmName} 初始設定完成…`);
        const c = await this.driver.waitCloudInit(v.vmName, (line) => this.log(id, line));
        if (c.code !== 0) throw new Error(`${v.vmName} 初始設定失敗：` + (c.stderr || c.stdout).trim());
      }
      this.#checkCancel(id);
      await provision(this.driver, lab, (line) => this.log(id, line));
      this.#checkCancel(id);
      this.sessions[id].runningSince = this.sessions[id].lastActivity = Date.now();
      delete this.sessions[id].incomplete;
      this.cancels.delete(id); // 已經建完：之前來不及生效的取消作廢（呼叫端會自己決定要不要刪）
      await this.save();
      this.log(id, "練習環境就緒");
      this.reserved.delete(id);
      this.invalidateList();
      this.busy.delete(id);
      this.publish(id, { state: "ready" });
      if (this.liveOf(id).listeners.size === 0) this.scheduleLeave(id);
    }
  }

  // ---------- 排隊 ----------
  queuePos(id) {
    return this.queue.findIndex((q) => q.id === id);
  }
  // 「別的練習開著」：有開機中的練習機，或正在建立（已預留資源）
  othersRunning(id) {
    const ids = new Set(this.reserved.keys());
    for (const [x, s] of Object.entries(this.sessions)) if (s.stoppedAt === null) ids.add(x);
    ids.delete(id);
    return ids.size;
  }
  queueInfo(id) {
    const i = this.queuePos(id);
    return i < 0 ? null : { position: i + 1, total: this.queue.length, running: this.othersRunning(id), since: this.queue[i].since, reason: this.queue[i].reason || "memory" };
  }
  // 練習網段是否被別人佔著：開機中或建立中的網路題。關機的不算（閒置自動關機後就讓出網段，
  // 不然排隊的人要等到它關機滿 deleteAfterStopMin 被刪才輪得到）；它要再開機時由 start 檢查網段是否空著
  bridgeHeld(id) {
    // busy：正在開機（或關機、刪除）中的也算，開機要等全部機器開完才標成開機中，這段時間不能讓別人進網段
    for (const [k, s] of Object.entries(this.sessions)) if (k !== id && s.bridge && (s.stoppedAt === null || this.busy.has(k))) return true;
    for (const [k, r] of this.reserved) if (k !== id && r.bridge) return true;
    return false;
  }
  // 目前佔著主機的所有練習（已建立、建立中、排隊中），給「每人同時幾題」的限制用
  holdings() {
    const out = new Map();
    for (const q of this.queue) out.set(q.id, { key: q.id, labId: q.lab.id, owner: q.lab.owner ?? null, ip: q.lab.ip ?? null, queued: true });
    for (const [k, r] of this.reserved) out.set(k, { key: k, labId: r.labId, owner: r.owner, ip: r.ip, queued: false });
    for (const [k, s] of Object.entries(this.sessions)) out.set(k, { key: k, labId: s.labId ?? k, owner: s.owner ?? null, ip: s.ip ?? null, queued: false });
    return [...out.values()];
  }
  publishQueue() {
    for (const q of this.queue) this.publish(q.id, { state: "queued", error: null });
  }
  /** 移出隊伍（取消、離開頁面、輪到了）。回傳原本有沒有在排。 */
  dequeue(id, { pump = true } = {}) {
    const i = this.queuePos(id);
    if (i < 0) return false;
    this.queue.splice(i, 1);
    this.publishQueue(); // 後面的人順位往前
    if (pump) this.pumpQueue();
    return true;
  }
  // 記憶體可能變多了（有練習關機、刪除、建立失敗，或定期盤點）：照順序試排頭，排頭還不夠就停（先到先建）
  pumpQueue() {
    if (this._pumping) {
      this._pumpAgain = true; // 正在處理：做完再跑一輪，免得剛釋出的記憶體要等下次盤點
      return;
    }
    if (!this.queue.length) return;
    this._pumping = true;
    this._pumpAgain = false;
    (async () => {
      try {
        let i = 0;
        while (i < this.queue.length) {
          const head = this.queue[i];
          const r = await this.create(head.lab, { random: head.random, fromQueue: true });
          if (r.queued) {
            if (r.reason === "bridge") {
              i++; // 等練習網段的人不擋後面不用網段的人
              continue;
            }
            break; // 記憶體還不夠，繼續等（先到先建）
          }
          if (this.queue[i] === head) {
            // 保險：create 沒把它移出（例如這題正在處理中）就移掉並通知，避免卡住整條隊伍
            this.dequeue(head.id, { pump: false });
            this.publish(head.id, { state: "none", error: r.error || "排隊失敗，請再按一次「建立練習環境」" });
          }
        }
      } catch (err) {
        console.error(`[${stamp()}] 排隊處理失敗，下次盤點再試：${err.message}`);
      } finally {
        this._pumping = false;
        if (this._pumpAgain) this.pumpQueue();
      }
    })();
  }

  // ---------- 開機／關機／刪除（出錯時一定解除「處理中」） ----------
  async start(id) {
    const s = this.sessions[id];
    if (!s || this.busy.has(id)) return;
    if (s.bridge && (this.bridgeHeld(id) || this.queue.some((q) => q.lab.vms.some((v) => v.nics)))) {
      // 關機期間練習網段讓給別人了（或有人在排）：現在開機會和別人的機器 IP 衝突
      this.publish(id, { error: "這一題要用的練習網段目前有其他人在用或在排隊，暫時不能開機。請按「重新建立」排隊，輪到時會自動建好。" });
      return;
    }
    this.busy.add(id);
    try {
      this.publish(id, { state: "starting", error: null });
      this.log(id, "開機中…");
      for (const n of s.vms) await this.driver.start(n);
      s.stoppedAt = null;
      s.note = null;
      s.runningSince = s.lastActivity = Date.now();
      await this.save();
      this.log(id, "已開機");
    } finally {
      this.invalidateList();
      this.busy.delete(id);
    }
    await this.safeRefresh(id);
  }

  // 重開這一題的練習機（批改「重開機後才算數」的步驟用）。處理中保護：重開途中自動規則不會動它。
  // 回傳 false＝目前不能重開（正在處理別的動作）；重開失敗會丟錯，狀態改回查到的實際狀態。
  async reboot(id, lab) {
    const s = this.sessions[id];
    if (!s || this.busy.has(id)) return false;
    this.busy.add(id);
    let ok = false;
    try {
      this.publish(id, { state: "rebooting", error: null });
      await rebootAll(this.driver, lab, (line) => this.log(id, line));
      s.lastActivity = Date.now();
      this.saveSoon();
      ok = true;
    } finally {
      this.invalidateList();
      this.busy.delete(id);
      await this.safeRefresh(id);
      // 查不到 Multipass 清單時 refresh 不會更新狀態：頁面不能一直停在「重開機中」
      if (this.liveOf(id).state === "rebooting")
        this.publish(id, ok ? { state: "ready" } : { state: "error", error: "重開機後狀態不明，請重新整理頁面；一直這樣請重新建立練習機" });
    }
    return true;
  }

  async halt(id, note) {
    const s = this.sessions[id];
    if (!s || this.busy.has(id)) return;
    this.busy.add(id);
    try {
      this.publish(id, { state: "stopping" });
      this.log(id, note);
      for (const n of s.vms) await this.driver.stop(n);
      s.stoppedAt = Date.now();
      s.note = note;
      await this.save();
    } finally {
      this.invalidateList();
      this.busy.delete(id);
    }
    await this.safeRefresh(id);
    this.pumpQueue();
  }

  // 動作本身已完成，只是查狀態失敗：寫紀錄就好，不要讓頁面以為動作失敗
  async safeRefresh(id) {
    try {
      await this.refresh(id);
    } catch (err) {
      console.error(`[${stamp()}] ${id}: 查詢狀態失敗：${err.message}`);
    }
  }

  async destroy(id, note = "刪除練習機") {
    if (this.dequeue(id) && !this.sessions[id]) {
      console.log(`[${stamp()}] ${id}: 取消排隊（${note}）`);
      this.publish(id, { state: "none", error: null });
      return;
    }
    const s = this.sessions[id];
    if (!s || this.busy.has(id)) return;
    this.busy.add(id);
    try {
      this.publish(id, { state: "deleting", results: null });
      this.log(id, note + "…");
      for (const n of s.vms) await this.driver.remove(n);
      delete this.sessions[id];
      await this.save();
      this.log(id, "已刪除");
      console.log(`[${stamp()}] ${id}: ${note}`);
      this.publish(id, { state: "none", results: null, error: null });
    } finally {
      this.invalidateList();
      this.busy.delete(id);
    }
    this.pumpQueue();
  }

  // ---------- 定期盤點 ----------
  async sweep() {
    if (this._sweeping) return; // 上一輪還沒做完就跳過，避免兩輪同時動同一台機器
    this._sweeping = true;
    try {
      await this.#sweepOnce();
    } finally {
      this._sweeping = false;
    }
  }

  async #sweepOnce() {
    const list = await this.listVms({ fresh: true });
    if (!list) return; // 讀不到 multipass 時不做任何刪除
    // 有機器在開機時驅動給的是「記住的狀態」，不是 Multipass 當下的實況：不據此刪除或判斷被手動關機，只做排隊
    if (list.stale) return this.pumpQueue();
    const now = Date.now();

    // 孤兒：有 VM 但沒有紀錄。狀態檔可信時才刪；不可信時只警告。
    const known = new Set(Object.values(this.sessions).flatMap((s) => s.vms));
    for (const v of list) {
      if (known.has(v.name)) continue;
      if (!this.stateTrusted) {
        console.error(`[${stamp()}] 發現沒有紀錄的練習機 ${v.name}；狀態檔曾損壞，不自動刪除`);
        continue;
      }
      console.log(`[${stamp()}] 刪除沒有紀錄的練習機 ${v.name}`);
      try {
        await this.driver.remove(v.name);
        this.invalidateList();
      } catch (err) {
        console.error(`[${stamp()}] 刪除 ${v.name} 失敗，下一輪再試：${err.message}`); // 不影響其他規則
      }
    }

    for (const [id, s] of Object.entries(this.sessions)) {
      if (this.busy.has(id)) continue;
      try {
        const states = s.vms.map((n) => list.find((v) => v.name === n)?.state);
        if (states.every((x) => x === undefined)) {
          delete this.sessions[id]; // VM 已被手動刪掉
          await this.save();
          this.publish(id, { state: "none" });
          continue;
        }
        const running = states.some((x) => x === "Running");
        if (running && s.stoppedAt !== null) {
          s.stoppedAt = null; // 被手動開機
          s.runningSince = s.lastActivity = now;
        }
        if (!running && s.stoppedAt === null) s.stoppedAt = now; // 被手動關機

        const P = this.policy;
        if (running && now - s.lastActivity > P.idleMin * MIN) {
          await this.halt(id, `閒置超過 ${P.idleMin} 分鐘，已自動關機`);
        } else if (running && now - s.runningSince > P.maxRunMin * MIN && !this.keep(id)) {
          await this.halt(id, `連續開機超過 ${P.maxRunMin} 分鐘，已自動關機`);
        } else if (!running && now - s.stoppedAt > P.deleteAfterStopMin * MIN && !this.keep(id)) {
          await this.destroy(id, `關機超過 ${P.deleteAfterStopMin} 分鐘，自動刪除`);
        }
        // 沒有任何頁面連著（例如後端重啟後沒人回來）→ 進入離開倒數
        if (this.sessions[id] && this.liveOf(id).listeners.size === 0) this.scheduleLeave(id);
      } catch (err) {
        console.error(`[${stamp()}] 盤點 ${id} 失敗：${err.message}`); // 一題出錯不影響其他題
        this.publish(id, { state: "error", error: "練習環境自動處理失敗，請按「重新建立」再試一次" });
      }
    }
    await this.save();
    this.pumpQueue();
    // 沒有練習、沒人連著、沒在排隊的頁面狀態：清掉，不讓每個來過的人都留一筆在記憶體裡
    for (const [k, l] of this.live)
      if (!this.sessions[k] && !l.listeners.size && !l.leaveTimer && this.queuePos(k) < 0 && !this.busy.has(k) && !this.reserved.has(k)) this.live.delete(k);
  }

  startSweeper() {
    const tick = () => this.sweep().catch((e) => console.error(`[${stamp()}] sweep:`, e));
    tick();
    this._sweepTimer = setInterval(tick, this.policy.sweepSec * 1000);
    if (this.driver.hostMem) {
      let watching = false;
      this._watchTimer = setInterval(() => {
        if (watching) return;
        watching = true;
        this.watchResources()
          .catch((e) => console.error(`[${stamp()}] 記憶體監測：${e.message}`))
          .finally(() => (watching = false));
      }, (this.policy.watchSec ?? 15) * 1000);
    }
  }

  // 測試與關閉程序用：停掉所有計時器
  stop() {
    clearInterval(this._sweepTimer);
    clearInterval(this._watchTimer);
    this._unRecover?.();
    clearTimeout(this._saveTimer);
    for (const t of this._timers) clearTimeout(t);
    this._timers.clear();
  }
}
