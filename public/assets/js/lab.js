// 練習頁：環境狀態（SSE 即時更新）、自動關機／刪除倒數、步驟與分層提示、驗證、真實終端機（xterm.js + WebSocket）。
"use strict";

const labId = new URLSearchParams(location.search).get("id") || "";
const api = (p) => `api/labs/${encodeURIComponent(labId)}${p}`;
const $ = (id) => document.getElementById(id);

let lab = null;
let renderedKey = null; // 目前畫面上的題目文字是用哪一組可變數字填的
let env = { state: "unknown" };
let clockSkew = 0; // 伺服器時間 − 本機時間
let term = null;
let fit = null;
let socket = null;
let verifying = false; // 批改請求進行中

const STATE_TEXT = {
  unknown: ["檢查中…", ""],
  none: ["尚未建立", ""],
  queued: ["排隊中", "busy"],
  creating: ["建立中…", "busy"],
  starting: ["開機中…", "busy"],
  stopping: ["關機中…", "busy"],
  rebooting: ["重開機中…", "busy"],
  deleting: ["刪除中…", "busy"],
  busy: ["處理中…", "busy"],
  ready: ["已就緒", "ready"],
  stopped: ["已關機（資料保留）", "busy"],
  error: ["發生問題", "error"],
};
const BUSY = new Set(["creating", "starting", "stopping", "rebooting", "deleting", "busy"]);
const HAS_VM = new Set(["ready", "stopped", "error", "busy", "starting", "stopping", "rebooting"]);

function el(tag, cls, text) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text !== undefined) n.textContent = text;
  return n;
}
const hhmm = (ms) => new Date(ms - clockSkew).toLocaleTimeString("zh-TW", { hour: "2-digit", minute: "2-digit", hour12: false });
const minsLeft = (ms) => Math.max(0, Math.ceil((ms - (Date.now() + clockSkew)) / 60000));

// ---------- 課程內容 ----------
// 可變數字：這次練習抽到的值（還沒建立時用題目的預設值），填進 {{名稱}}
const currentParams = () => env.params || Object.fromEntries(Object.entries(lab.params || {}).map(([k, v]) => [k, String(v.default)]));
function fill(s, p) {
  return String(s).replace(/\{\{\s*([A-Za-z_][A-Za-z0-9_]*)\s*\}\}/g, (m, k) => (Object.hasOwn(p, k) ? p[k] : m));
}

function renderMeta() {
  document.title = `${lab.title}｜opskata 維運修煉場`;
  $("lab-title").textContent = lab.title;
  const vmText = lab.vms.length > 1 ? `${lab.vms.length} 台練習機` : "1 台練習機";
  $("lab-meta").append(el("span", "pill", lab.exam || "LFCS"), el("span", "pill", lab.domain), el("span", "pill", lab.competency), el("span", "pill", `約 ${lab.minutes} 分鐘`), el("span", "pill", vmText));
  $("random-wrap").hidden = !Object.keys(lab.params || {}).length;
  // 有學習筆記的能力：放連結（新分頁開啟，不觸發「離開就刪除練習機」）
  if (lab.competencyId && window.LFCS?.hasNote(lab.competencyId)) {
    $("lab-note-link").href = `learn/${encodeURIComponent(lab.competencyId)}.html`;
    $("lab-note").hidden = false;
  }
}

// 題目文字（情境、實考題型、步驟、提示）。可變數字換了（重新建立）就整個重畫，提示也收起來。
function renderLab() {
  const p = currentParams();
  renderedKey = JSON.stringify(p);
  $("lab-scenario").textContent = fill(lab.scenario, p);
  if (lab.task) {
    $("exam-task-text").textContent = fill(lab.task.text, p);
    $("exam-task").hidden = false;
  }

  const list = $("steps");
  list.replaceChildren();
  lab.steps.map((s) => ({ ...s, title: fill(s.title, p), detail: fill(s.detail, p), hints: s.hints.map((h) => fill(h, p)) })).forEach((s) => {
    const li = el("li", "step");
    li.id = `step-${s.id}`;
    const head = el("div", "step__head");
    const body = el("div");
    body.append(el("h3", "step__title", s.title), el("p", "step__detail", s.detail));
    if (s.afterReboot) body.append(el("p", "step__reboot", "這一步會在重開機後檢查：設定要能撐過重開機才算通過"));
    const result = el("p", "step__result");
    result.hidden = true;
    const hints = el("div", "step__hints");
    const hintBtn = el("button", "btn btn--ghost");
    hintBtn.type = "button";
    hintBtn.append(el("span", "icon icon--bulb"), document.createTextNode("看提示"));
    const labels = ["提示 1｜方向", "提示 2｜指令", "提示 3｜完整解答"];
    let shown = 0;
    hintBtn.addEventListener("click", () => {
      if (shown >= s.hints.length) return;
      const h = el("div", "hint");
      h.append(el("span", "hint__label", labels[shown] || `提示 ${shown + 1}`));
      if (shown === s.hints.length - 1) h.append(el("code", "", s.hints[shown]));
      else h.append(document.createTextNode(s.hints[shown]));
      hints.insertBefore(h, hintBtn);
      shown += 1;
      hintBtn.lastChild.textContent = shown < s.hints.length ? (shown === s.hints.length - 1 ? "看完整解答" : "下一個提示") : "提示已全部顯示";
      hintBtn.disabled = shown >= s.hints.length;
    });
    hints.append(hintBtn);
    body.append(result, hints);
    head.append(el("span", "step__num"), body);
    li.append(head);
    list.append(li);
  });
}

// ---------- 環境狀態 ----------
function setEnv(data) {
  if (data.now) clockSkew = data.now - Date.now();
  env = { ...env, ...data };
  if (lab && JSON.stringify(currentParams()) !== renderedKey) renderLab();
  const st = env.state;
  const [text, tone] = STATE_TEXT[st] || [st, ""];
  $("env-label").textContent = `練習環境：${text}`;
  $("env-light").className = `envcard__light${tone ? ` envcard__light--${tone}` : ""}`;

  const busy = BUSY.has(st);
  if (st === "creating" || st === "deleting" || st === "none") clearResults();
  $("btn-create").hidden = !(st === "none" || (st === "error" && !env.times));
  $("btn-start").hidden = st !== "stopped";
  $("btn-rebuild").hidden = !(st === "ready" || st === "stopped" || (st === "error" && env.times));
  $("btn-delete").hidden = !(HAS_VM.has(st) && !busy);
  $("btn-cancel-queue").hidden = st !== "queued";
  $("btn-verify").disabled = st !== "ready" || verifying;
  if (verifying) {
    // 批改進行中（含重開機）：狀態變化不要覆寫按鈕與「驗證中」的說明
    if (st === "rebooting") $("verify-summary").textContent = "練習機重開機中，開好後會接著批改（約 30 秒）…";
    else if (st === "ready" && /重開機中/.test($("verify-summary").textContent)) $("verify-summary").textContent = "重開機完成，批改中…";
  } else if (st === "rebooting") {
    $("verify-summary").textContent = "練習機重開機中，開好後會接著批改（約 30 秒）…";
    $("verify-summary").className = "verify__summary";
  } else if (!env.results || st !== "ready") {
    $("verify-summary").textContent = st === "ready" ? "做完步驟後按「驗證」" : "環境就緒後即可驗證";
    $("verify-summary").className = "verify__summary";
  }

  const note = $("env-note");
  if (st === "queued" && env.queue) {
    const q = env.queue;
    const why =
      q.reason === "bridge"
        ? "這一題要用到主機的練習網段，同一時間只能有一個人做網路題（目前有人在用）。"
        : `主機記憶體目前不夠再開一題（有 ${q.running} 個練習開著）。`;
    note.textContent = `${why}你排在第 ${q.position} 位${q.position > 1 ? `，前面還有 ${q.position - 1} 位` : ""}。前面的練習結束後會自動開始建立，不用重新整理；關掉這個頁面會取消排隊。`;
    note.hidden = false;
  } else {
    note.hidden = !(st === "stopped" && env.note);
    note.textContent = env.note || "";
  }
  const err = $("env-error");
  // 練習機服務（Multipass）中斷：系統會自動恢復，先告訴使用者發生什麼事、要不要動手
  const down = env.service?.down ? `${env.help}（已中斷 ${Math.max(1, Math.round((env.now - env.service.since) / 1000))} 秒）` : "";
  const msg = down || env.error || "";
  err.hidden = !msg;
  err.textContent = msg;

  const log = $("env-log");
  if (env.log && env.log.length && (busy || st === "error")) {
    log.hidden = false;
    log.textContent = env.log.join("\n");
    log.scrollTop = log.scrollHeight;
  } else if (!busy && st !== "error") {
    log.hidden = true;
  }
  renderPolicy();

  // 自動重連倒數中、或已經重試到上限（等使用者按「重新連線」）時，狀態更新不要插隊連線
  if (st === "ready") {
    if (!retryTimer && retryCount < RETRY_DELAYS.length) connectTerminal();
  } else
    disconnectTerminal(
      st === "queued" ? "排隊中：輪到你之後會自動建立練習機並連上終端機。" : st === "creating" || st === "starting" ? "練習機準備中，完成後會自動連線…" : st === "rebooting" ? "練習機重開機中，開好後會自動重新連線…" : st === "stopped" ? "練習機已關機。按左側「開機，繼續練習」即可接著做。" : "練習環境建立好之後，這裡會自動連上練習機的終端機。"
    );
}

function renderPolicy() {
  const ul = $("env-policy");
  const p = env.policy;
  const t = env.times;
  ul.replaceChildren();
  if (!p) return (ul.hidden = true);
  const items = [];
  if (env.state === "ready" && t) {
    const idleAt = t.lastActivity + p.idleMin * 60000;
    const maxAt = t.runningSince + p.maxRunMin * 60000;
    const first = Math.min(idleAt, maxAt);
    items.push(`${hhmm(first)} 會自動關機（約 ${minsLeft(first)} 分鐘後；${idleAt <= maxAt ? `閒置 ${p.idleMin} 分鐘` : `連續開機上限 ${p.maxRunMin} 分鐘`}），在終端機打字或按驗證會延後`);
  } else if (env.state === "stopped" && t && t.stoppedAt) {
    const delAt = t.stoppedAt + p.deleteAfterStopMin * 60000;
    items.push(`若一直沒開機，${hhmm(delAt)} 會自動刪除`);
  } else {
    items.push(`閒置 ${p.idleMin} 分鐘或連續開機 ${p.maxRunMin} 分鐘會自動關機；關機 ${p.deleteAfterStopMin / 60} 小時後自動刪除`);
  }
  items.push(`離開或關閉這個頁面，約 ${Math.round(p.leaveGraceSec / 60)} 分鐘後練習機會自動刪除`);
  for (const i of items) ul.append(el("li", "", i));
  ul.hidden = false;
}
setInterval(() => env.policy && renderPolicy(), 30000);

let es = null;
function watchEvents() {
  es?.close();
  es = new EventSource(api("/events"));
  es.onmessage = (ev) => {
    const data = JSON.parse(ev.data);
    if (data.state === "unknown") return;
    setEnv(data);
  };
}
// 瀏覽器會暫留剛離開的頁面（方便按「上一頁」），連線不關就一直佔著：連開 7 題會卡住，後端也以為人還在、不會倒數刪除練習機
window.addEventListener("pagehide", () => es?.close());
window.addEventListener("pageshow", (e) => { if (e.persisted && es) watchEvents(); }); // 從暫留回來：接回去，後端會先送一次最新狀態

async function call(path, method = "POST") {
  const r = await fetch(api(path), { method });
  const body = await r.json().catch(() => ({}));
  // 同一個瀏覽器已經開著別題：先不顯示錯誤，由呼叫的地方問要不要換
  if (!r.ok && body.error && !body.conflict?.mine) setEnv({ error: body.error });
  return { ok: r.ok, body };
}

// ---------- 終端機 ----------
// 斷線自動重連：間隔 1、2、4、8 秒，之後每 15 秒一次，共 10 次（約 1 分 45 秒，
// 涵蓋主機重開機約 1 分鐘）；都失敗才顯示「重新連線」按鈕
const RETRY_DELAYS = [1000, 2000, 4000, 8000, 15000, 15000, 15000, 15000, 15000, 15000];
let retryCount = 0;
let retryTimer = null;
let replaying = false; // 正在畫後端補送的舊內容：終端機對舊內容的自動回話不能送出去

// 分頁代號：斷線後約 2 分鐘內，同一個分頁（按「上一頁」、重新整理、網路閃斷）回來會接回原本的終端機
const termSid = sessionStorage.getItem("lp.term") || Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => b.toString(16).padStart(2, "0")).join("");
sessionStorage.setItem("lp.term", termSid);
const REPLAY_MARK = "\x1b]7777;replay\x07"; // 後端說「下一段是補送的舊內容」（server/terminal.js）

function sendSize() {
  // 二進位訊框＝控制訊息（後端用它改練習機裡的行列數）；鍵盤輸入走文字訊框
  if (socket && socket.readyState === 1) socket.send(new TextEncoder().encode(JSON.stringify({ resize: [term.cols, term.rows] })));
}

function ensureTerm() {
  if (term) return;
  term = new window.Terminal({
    cursorBlink: true,
    fontFamily: 'ui-monospace, Menlo, Monaco, Consolas, "Liberation Mono", monospace',
    fontSize: 14,
    theme: { background: "#1c1c1c", foreground: "#e8e8e8", cursor: "#3ecf8e", selectionBackground: "#3a5a4a" },
  });
  fit = new window.FitAddon.FitAddon();
  term.loadAddon(fit);
  term.open($("term-screen"));
  term.onData((d) => !replaying && socket && socket.readyState === 1 && socket.send(d));
  term.onResize(sendSize);
  // 視窗縮放、版面改變（例如手機轉向）都會改到終端機區塊的大小
  const refit = () => !$("term-screen").hidden && fit.fit();
  if (window.ResizeObserver) new ResizeObserver(refit).observe($("term-screen"));
  else window.addEventListener("resize", refit);
}

function clearRetry() {
  clearTimeout(retryTimer);
  retryTimer = null;
}

function connectTerminal({ manual = false } = {}) {
  if (socket && socket.readyState <= 1) return;
  if (manual) retryCount = 0;
  clearRetry();
  $("term-empty").hidden = true;
  $("term-screen").hidden = false;
  $("btn-reconnect").hidden = true;
  ensureTerm();
  fit.fit();
  if (retryCount === 0) {
    term.reset();
    term.write("連線到練習機中…\r\n");
  }
  const proto = location.protocol === "https:" ? "wss" : "ws";
  const ws = new WebSocket(`${proto}://${location.host}/${api("/terminal")}?cols=${term.cols}&rows=${term.rows}&sid=${termSid}`);
  socket = ws;
  replaying = false; // 上一條連線可能在補送到一半時斷掉
  ws.binaryType = "arraybuffer";
  let openedAt = 0;
  let endedByServer = false; // 後端送了「終端機連線已結束」：shell 自己結束（例如打了 exit），不是斷線
  const dec = new TextDecoder();
  ws.onmessage = (ev) => {
    if (ev.data === REPLAY_MARK) return void (replaying = true);
    const data = typeof ev.data === "string" ? ev.data : new Uint8Array(ev.data);
    if ((typeof data === "string" ? data : dec.decode(data)).includes("[終端機連線已結束]")) endedByServer = true;
    if (replaying) term.write(data, () => (replaying = false));
    else term.write(data);
  };
  ws.onopen = () => {
    openedAt = Date.now();
    // 接回原本終端機時，後端會先清畫面再補送內容，這行就不會留著
    if (retryCount > 0) term.write("\r\n\x1b[32m[已重新連上練習機，這是新開的終端機]\x1b[0m\r\n");
    // 多台主機的題目終端機連 base；單台時顯示題目主機名（cloud-init 設的 hostname）
    $("term-title").textContent = `ubuntu@${lab.vms?.length > 1 ? lab.terminal : lab.task?.host || lab.terminal}`;
    fit.fit();
    sendSize(); // 連線期間視窗可能改過大小
    if (!document.querySelector(".tour")) term.focus(); // 導覽開著時不要搶走焦點
  };
  ws.onclose = () => {
    if (socket !== ws) return;
    socket = null;
    if (env.state !== "ready") return; // 關機、重開機等：由狀態更新決定要不要再連
    // 連上後撐過 5 秒才算真的連好，重試次數才歸零；一連上就斷的情況不會無限重連
    if (openedAt && Date.now() - openedAt > 5000) retryCount = 0;
    if (endedByServer) {
      retryCount = RETRY_DELAYS.length; // 不自動重連，等使用者按
      term.write("\r\n[要再開一個終端機，按右上角「重新連線」]\r\n");
      $("btn-reconnect").hidden = false;
      return;
    }
    if (retryCount < RETRY_DELAYS.length) {
      const wait = RETRY_DELAYS[retryCount++];
      term.write(`\r\n\x1b[33m[連線中斷，${Math.round(wait / 1000)} 秒後自動重新連線（第 ${retryCount}／${RETRY_DELAYS.length} 次）]\x1b[0m\r\n`);
      retryTimer = setTimeout(() => env.state === "ready" && connectTerminal(), wait);
    } else {
      term.write("\r\n\x1b[31m[自動重連失敗。請確認網路後按右上角「重新連線」；一直失敗請重新整理頁面]\x1b[0m\r\n");
      $("btn-reconnect").hidden = false;
    }
  };
}

function disconnectTerminal(message) {
  clearRetry();
  retryCount = 0;
  if (socket) {
    socket.onclose = null;
    socket.close();
    socket = null;
  }
  $("btn-reconnect").hidden = true;
  $("term-title").textContent = "終端機";
  $("term-screen").hidden = true;
  $("term-empty").hidden = false;
  $("term-empty").querySelector("p").textContent = message;
}

// 筆電睡眠喚醒、網路恢復：馬上重連，不等倒數
window.addEventListener("online", () => env.state === "ready" && !socket && connectTerminal({ manual: true }));

// ---------- 驗證 ----------
async function runVerify() {
  if (verifying) return;
  verifying = true;
  const btn = $("btn-verify");
  btn.disabled = true;
  $("verify-summary").textContent = lab.steps.some((s) => s.afterReboot) ? "驗證中（會先檢查一次、重開機後再檢查一次）…" : "驗證中…";
  let r, data;
  try {
    r = await fetch(api("/verify"), { method: "POST" });
    data = await r.json().catch(() => ({ error: "驗證失敗" }));
  } catch {
    r = { ok: false };
    data = { error: "連不到伺服器，請稍後再按一次「驗證」" };
  } finally {
    verifying = false;
  }
  btn.disabled = env.state !== "ready";
  if (!r.ok) {
    $("verify-summary").textContent = data.error || "驗證失敗";
    return;
  }
  env.results = data;
  showResults(data);
  if (window.LabProgress) window.LabProgress.record(labId, data);
}

function clearResults() {
  if (!lab) return;
  env.results = null;
  $("btn-finish").hidden = true;
  for (const s of lab.steps) {
    const li = $(`step-${s.id}`);
    li.classList.remove("step--pass", "step--fail");
    const p = li.querySelector(".step__result");
    p.replaceChildren();
    p.hidden = true;
  }
}

function showResults(data) {
  for (const s of lab.steps) {
    const li = $(`step-${s.id}`);
    const res = data.results[s.id];
    const p = li.querySelector(".step__result");
    li.classList.remove("step--pass", "step--fail");
    p.replaceChildren();
    if (!res) {
      p.hidden = true;
      continue;
    }
    li.classList.add(res.pass ? "step--pass" : "step--fail");
    p.className = `step__result step__result--${res.pass ? "pass" : "fail"}`;
    p.append(el("span", `icon icon--${res.pass ? "check" : "x"}`), document.createTextNode(res.message));
    p.hidden = false;
  }
  const done = data.passed === data.total;
  const s = $("verify-summary");
  s.textContent = done ? (lab.warmup ? "暖身完成！回到題目練習挑一項能力開始練習吧。" : `全部 ${data.total} 步通過，完成！`) : `通過 ${data.passed}／${data.total} 步`;
  s.className = `verify__summary${done ? " verify__summary--done" : ""}`;
  $("btn-finish").hidden = !done;
}

// ---------- 離開 ----------
function leaveMessage() {
  return `離開這個練習會刪除練習機（${lab.vms.length} 台），上面的操作都會消失。確定離開嗎？`;
}

// ---------- 啟動 ----------
async function init() {
  const r = await fetch(api(""));
  if (!r.ok) {
    $("lab-title").textContent = "找不到這個練習";
    return;
  }
  lab = await r.json();
  renderMeta();
  renderLab();

  const createPath = () => ($("opt-random").checked ? "/env?random=1" : "/env");
  $("btn-create").addEventListener("click", async () => {
    let { ok, body } = await call(createPath());
    // 每人同時只能開一題：問要不要結束正在做的那一題，改開這一題
    if (!ok && body.conflict?.mine) {
      const names = body.conflict.labs.map((l) => `「${l.title}」`).join("、");
      if (!confirm(`你正在做${names}，同時只能開一題。\n\n要刪除那一題的練習機（上面的變更都會消失），改開這一題嗎？`)) return;
      ({ ok, body } = await call(createPath() + (createPath().includes("?") ? "&" : "?") + "replace=1"));
    }
    if (ok) setEnv({ state: body.state || "creating", log: [], error: null });
  });
  $("btn-start").addEventListener("click", () => call("/start").then(({ ok }) => ok && setEnv({ state: "starting", log: [] })));
  $("btn-rebuild").addEventListener("click", async () => {
    if (!confirm("重建會刪除目前練習機上的所有變更，從初始狀態重新開始。確定嗎？")) return;
    const { ok } = await call(createPath());
    if (ok) setEnv({ state: "creating", log: [], error: null });
  });
  $("btn-cancel-queue").addEventListener("click", () => call("/env", "DELETE"));
  const destroy = () => call("/env", "DELETE").then(() => setEnv({ state: "deleting", log: [] }));
  $("btn-delete").addEventListener("click", () => confirm("刪除練習機？上面的所有變更都會消失。") && destroy());
  $("btn-finish").addEventListener("click", () => confirm("結束練習並刪除練習機？") && destroy());
  $("btn-verify").addEventListener("click", runVerify);
  $("btn-reconnect").addEventListener("click", () => connectTerminal({ manual: true }));

  // 從頁面內的連結離開：先確認，確認後立刻刪除練習機
  for (const a of document.querySelectorAll("a[href]")) {
    if (a.target === "_blank") continue; // 新分頁開的連結（學習筆記）不會離開練習頁
    a.addEventListener("click", async (ev) => {
      if (env.state === "queued") {
        fetch(api("/leave"), { method: "POST", keepalive: true }).catch(() => {}); // 排隊中離開：直接取消排隊，不用確認（keepalive：換頁也會送出）
        return;
      }
      if (!HAS_VM.has(env.state) && !BUSY.has(env.state)) return;
      ev.preventDefault();
      if (!confirm(leaveMessage())) return;
      await call("/leave");
      location.href = a.href;
    });
  }
  // 直接關分頁或關瀏覽器：後端偵測到頁面斷線，倒數後自動刪除（見 env-policy 說明）

  setEnv(await (await fetch(api("/env"))).json());
  $("opt-random").checked = !!env.random; // 沿用這次練習的出題方式
  if (env.results) showResults(env.results);
  watchEvents();

  // 新手導覽：第一次來自動出現；之後按上方「操作導覽」重看
  $("btn-tour").addEventListener("click", () => window.LabTour && window.LabTour.start());
  if (window.LabTour && !window.LabTour.seen()) window.LabTour.start();
}

document.addEventListener("DOMContentLoaded", init);
