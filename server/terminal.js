// 網頁終端機的 shell：壽命跟著「這個分頁」，不跟著連線。
// 按「上一頁」、重新整理、網路或 ssh 通道閃斷時，連線會斷但 shell 先留著，同一個分頁在時限內回來就接回去。
const MAX_REPLAY = 256 * 1024; // 接回時補送最近的輸出（位元組）
const SID_RE = /^[a-z0-9-]{8,40}$/; // 分頁代號（頁面自己產生）
// 補送內容前先送這個記號。輸出裡可能有「游標在哪、什麼顏色」這類詢問，瀏覽器會自動回話；
// 頁面看到記號，就知道下一段是舊內容，畫出來的期間不把回話送進 shell（終端機本身不認得這個記號，不會顯示）
const REPLAY_MARK = "\x1b]7777;replay\x07";
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

export class Shells {
  constructor({ driver, keepMs, max, onError }) {
    Object.assign(this, { driver, keepMs, max, onError });
    this.all = new Set();
  }

  /** 找這個分頁原本的 shell；沒帶代號或代號不合格就沒有 */
  find(labKey, vmName, sid) {
    if (!SID_RE.test(sid || "")) return null;
    return [...this.all].find((s) => s.keep && s.labKey === labKey && s.vmName === vmName && s.sid === sid) || null;
  }

  /** 還能不能再開一個：滿了就先關掉離開最久的，都有人在用才說不行 */
  room() {
    if (this.all.size < this.max) return true;
    const parked = [...this.all].filter((s) => !s.ws).sort((a, b) => a.parkedAt - b.parkedAt);
    if (parked[0]) this.drop(parked[0]);
    return this.all.size < this.max;
  }

  /** 登記並開一個 shell。先登記再等它開好：等的時候練習機重開機、使用者交卷，都關得到它 */
  open(labKey, vmName, sid, ws, size) {
    const s = { labKey, vmName, sid, keep: SID_RE.test(sid || ""), ws: null, proc: null, out: "", modes: new Map(), sizing: Promise.resolve(), dead: false, onDrop: null };
    this.all.add(s);
    this.attach(s, ws, size);
    this.#start(s, size).catch((err) => {
      this.onError(s, err);
      this.drop(s);
    });
    return s;
  }

  async #start(s, [cols, rows]) {
    const proc = await this.driver.shell(s.vmName, cols, rows);
    if (s.dead) return proc.kill("SIGHUP"); // 準備連線時對方已離開
    s.proc = proc;
    const end = (msg) => {
      s.ws?.send(msg);
      s.ws?.close();
      this.drop(s);
    };
    proc.on("error", (err) => {
      this.onError(s, err);
      end("\r\n[終端機無法啟動，請重新整理頁面]\r\n");
    });
    proc.stdin.on("error", () => {}); // 程序已結束時寫入會出錯，忽略即可
    const output = (d) => {
      if (s.keep) this.#remember(s, d);
      s.ws?.send(d);
    };
    proc.stdout.on("data", output);
    proc.stderr.on("data", output);
    proc.on("close", () => end("\r\n[終端機連線已結束]\r\n"));
    if (s.want && String(s.want) !== String([cols, rows])) this.resize(s, ...s.want);
  }

  /** 把連線接到 shell。原本還有別的連線就由新的接手，舊的帶「已結束」字樣，頁面才不會自動重連搶回去 */
  attach(s, ws, [cols, rows]) {
    clearTimeout(s.timer);
    const old = s.ws;
    s.ws = ws;
    if (old) {
      old.send("\r\n[這個終端機改在另一個分頁使用，要拿回來請按「重新連線」]\r\n[終端機連線已結束]\r\n");
      old.close();
    }
    ws.on("close", () => {
      if (s.dead || s.ws !== ws) return; // 已經關掉，或被新的連線接手
      s.ws = null;
      s.parkedAt = Date.now();
      if (s.keep) s.timer = setTimeout(() => this.drop(s), this.keepMs);
      else this.drop(s);
    });
    if (!s.proc) {
      s.want = [cols, rows]; // shell 還沒開好：等開好再套用
      return;
    }
    // 先清畫面再補送，頁面上留著舊內容也不會重複；接著改一次大小，讓 vim、top 這類全螢幕程式重畫
    const modes = [...s.modes].map(([m, on]) => `\x1b[?${m}${on}`).join("");
    ws.send(REPLAY_MARK);
    ws.send(Buffer.from(`\x1bc${modes}${s.out}`, "latin1"));
    this.resize(s, cols, rows - 1);
    s.sizing = s.sizing.then(() => wait(100)); // 分開送，練習機才會收到兩次改大小
    this.resize(s, cols, rows);
  }

  // 用 latin1 存，一個字元就是一個位元組；太長時從附近的換行切，沒有就從控制碼開頭或完整的字切，不會切壞中文或控制碼。
  // 被切掉的部分若開過特殊模式（例如全螢幕），記下最後的狀態，補送時先還原
  #remember(s, d) {
    s.out += Buffer.from(d).toString("latin1");
    if (s.out.length < MAX_REPLAY * 1.25) return;
    const cut = s.out.length - MAX_REPLAY;
    const near = s.out.slice(cut, cut + 4096);
    const at = cut + (near.indexOf("\n") + 1 || Math.max(near.search(/\x1b/), 0) || Math.max(near.search(/[^\x80-\xbf]/), 0));
    for (const [, ids, on] of s.out.slice(0, at).matchAll(/\x1b\[\?([\d;]+)([hl])/g)) for (const m of ids.split(";")) s.modes.set(m, on);
    s.out = s.out.slice(at);
  }

  write(s, text) {
    if (s.proc && !s.proc.stdin.destroyed) s.proc.stdin.write(text);
  }

  /** 改大小要排隊：一次只做一個，最後送的才會是最後的結果 */
  resize(s, cols, rows) {
    if (!this.driver.resizeShell) return;
    if (!s.proc) return void (s.want = [cols, rows]);
    s.sizing = s.sizing.then(() => !s.dead && this.driver.resizeShell(s.proc, cols, rows)).catch(() => {});
  }

  /** 練習機離開「可使用」狀態：它的 shell 都失效。保留中的馬上關；頁面還開著的等頁面自己斷，之後不能再接回 */
  expire(labKey) {
    for (const s of this.all) {
      if (s.labKey !== labKey) continue;
      s.keep = false;
      if (!s.ws) this.drop(s);
    }
  }

  drop(s) {
    if (s.dead) return;
    s.dead = true;
    clearTimeout(s.timer);
    this.all.delete(s);
    s.onDrop?.();
    s.proc?.kill("SIGHUP");
    if (s.ws && !s.ws.closed) s.ws.socket.destroy();
  }

  closeAll() {
    for (const s of this.all) this.drop(s);
  }
}
