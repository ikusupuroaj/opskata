// 模擬考試頁：開考、倒數計時、題號切換、base 與各題練習機狀態（每 2 秒向後端查一次）、終端機（整場連在 base）、成績。
"use strict";

const $ = (id) => document.getElementById(id);
let data = null; // 後端最近一次回的畫面資料
let clockSkew = 0; // 伺服器時間 − 本機時間
let pollTimer = null;
let term = null;
let fit = null;
let socket = null;
let wanted = false; // 終端機是否該連著（base 就緒後一直連著，換題不斷線）
let seq = 0; // 請求編號：比最新一次請求早送出的回應晚到時不採用（避免換題後畫面跳回上一題）

function el(tag, cls, text) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text !== undefined) n.textContent = text;
  return n;
}

async function call(path, method = "POST") {
  const my = ++seq;
  const r = await fetch(`api/exam${path}`, { method });
  const body = await r.json().catch(() => ({}));
  if (r.ok && my === seq) render(body);
  return { ok: r.ok, body };
}

// ---------- 畫面切換 ----------
function show(view) {
  for (const v of ["start", "exam", "result"]) $(`view-${v}`).hidden = v !== view;
}

function render(d) {
  data = d;
  clockSkew = d.now - Date.now();
  const ex = d.exam;
  if ((ex?.state === "active" || ex?.state === "grading") && !pollTimer) pollTimer = setTimeout(poll, 2000);
  if (!ex || ex.state === "finished") {
    // 網址帶 #h=開考時間：看歷史成績裡的那一場（沒有進行中的考試時才看得到）
    const at = Number((location.hash.match(/^#h=(\d+)$/) || [])[1]);
    const past = at && !ex ? (d.history || []).find((h) => h.startedAt === at) : null;
    if (past) return renderResult({ ...past, state: "finished", finishedAt: past.at, questions: past.questions.map((q, index) => ({ ...q, index })) }, { past: true });
    if (!ex) return renderStart();
  }
  if (ex.state === "active") return renderExam(ex);
  renderResult(ex);
}

function renderStart() {
  show("start");
  $("clock").hidden = true;
  disconnectTerminal("");
  const box = $("kinds");
  box.replaceChildren();
  if (!data.enabled) {
    showStartError("模擬考試只在「個人模式」開放（同一個人要同時開好幾題的練習機）。請管理員執行 sudo opskata → 設定 → 安裝模式，改成個人。");
    return;
  }
  const desc = { full: "21 題，和實考一樣的時間；最近兩場都沒出現的題目一定出，連續三場考到每一題。成績保留最近 3 次", short: "6 題，五個領域各至少 1 題，先熟悉流程（不記成績、不影響出題）" };
  for (const [k, v] of Object.entries(data.kinds)) {
    const card = el("div", "exam__kind");
    card.append(el("h2", "exam__kind-title", `${v.label}｜${v.minutes} 分鐘`), el("p", "exam__kind-desc", desc[k] || ""));
    const b = el("button", "btn btn--primary");
    b.type = "button";
    b.append(el("span", "icon icon--play"), `開始${v.label}`);
    b.addEventListener("click", () => startExam(k, v));
    card.append(b);
    box.append(card);
  }
  renderHistory(data.history || []);
}

// 最近 3 次正式版：每場一行（日期、分數、及格），點進去換到那一場的結果頁；旁邊可以刪除
const when = (t) => new Date(t).toLocaleString("zh-TW", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false });
function renderHistory(list) {
  $("history-wrap").hidden = !list.length;
  const ol = $("history-list");
  ol.replaceChildren();
  for (const h of list) {
    const s = h.summary;
    const li = el("li", `exam__hist${s.pass ? " exam__hist--pass" : ""}`);
    const a = el("a", "exam__hist-go");
    a.href = `#h=${h.startedAt}`;
    a.append(el("span", "exam__hist-when", when(h.at)), el("span", "exam__hist-score", `${s.percent} 分`), el("span", "exam__hist-pass", s.pass ? "及格" : "未及格"), el("span", "exam__hist-meta", `完全答對 ${s.full}／${s.count} 題${h.reason === "時間到" ? "・時間到自動交卷" : ""}`), el("span", "exam__hist-more", "看結果 →"));
    const del = el("button", "btn btn--ghost exam__hist-del");
    del.type = "button";
    del.setAttribute("aria-label", `刪除 ${when(h.at)} 這一場的成績`);
    del.append(el("span", "icon icon--trash"), document.createTextNode("刪除"));
    del.addEventListener("click", async () => {
      if (!confirm(`刪除 ${when(h.at)} 這一場的成績？刪除後無法復原。\n\n下一場正式版出題會改看剩下的紀錄：「前 2 場都沒出的題目一定出」是以剩下的紀錄來算。`)) return;
      del.disabled = true;
      const r = await call(`/history?at=${encodeURIComponent(h.startedAt)}`, "DELETE");
      if (!r.ok) {
        del.disabled = false;
        alert(r.body.error || "刪除失敗，請稍後再試。");
      }
    });
    li.append(a, del);
    ol.append(li);
  }
}
function showStartError(msg) {
  $("start-error").textContent = msg;
  $("start-error").hidden = !msg;
}

async function startExam(kind, v, replace = false) {
  if (!replace && !confirm(`開始${v.label}？\n\n計時 ${v.minutes} 分鐘，開始後不會暫停；中途關掉分頁，時間照樣在走。`)) return;
  showStartError("");
  const r = await call(`?kind=${kind}${replace ? "&replace=1" : ""}`);
  if (r.ok) return;
  if (r.body.conflict?.mine && confirm(r.body.error)) return startExam(kind, v, true);
  showStartError(r.body.error || "無法開始，請稍後再試");
}

// ---------- 考試中 ----------
const STATE = {
  pending: ["還沒開機", ""],
  none: ["還沒開機", ""],
  unknown: ["檢查中…", "busy"],
  queued: ["等待中…", "busy"],
  creating: ["開機中（第一次約 1～2 分鐘）…", "busy"],
  starting: ["開機中…", "busy"],
  stopping: ["關機中…", "busy"],
  rebooting: ["重開機中…", "busy"],
  deleting: ["處理中…", "busy"],
  busy: ["處理中…", "busy"],
  ready: ["已就緒", "ready"],
  stopped: ["閒置已關機，正在開回來…", "busy"],
  error: ["發生問題", "error"],
};

function pad(n) {
  return String(n).padStart(2, "0");
}
function tick() {
  const ex = data?.exam;
  if (!ex || ex.state !== "active") return;
  // 暫停中（不是考生造成的中斷）：剩餘時間停在後端算好的值，不往下倒數
  const left = Math.max(0, ex.paused ? ex.endsAt - data.now : ex.endsAt - (Date.now() + clockSkew));
  const s = Math.floor(left / 1000);
  const c = $("clock");
  c.hidden = false;
  c.textContent = `${ex.paused ? "計時暫停：" : ""}剩 ${pad(Math.floor(s / 3600))}:${pad(Math.floor((s % 3600) / 60))}:${pad(s % 60)}`;
  c.classList.toggle("exam__clock--low", left < 10 * 60000);
  if (left === 0 && !ex.paused) poll(); // 時間到：讓後端交卷，畫面換成批改中
}

function renderExam(ex) {
  show("exam");
  tick();
  const cur = ex.questions[ex.current];
  // 題號
  const nav = $("qnav");
  if (nav.children.length !== ex.questions.length) {
    nav.replaceChildren();
    for (const q of ex.questions) {
      const b = el("button", "exam__q", String(q.index + 1));
      b.type = "button";
      b.setAttribute("role", "listitem");
      b.addEventListener("click", () => go(q.index));
      nav.append(b);
    }
  }
  ex.questions.forEach((q, i) => {
    const b = nav.children[i];
    b.classList.toggle("exam__q--current", i === ex.current);
    b.classList.toggle("exam__q--seen", q.visited && !q.final);
    b.classList.toggle("exam__q--parked", q.parked && !q.final);
    b.classList.toggle("exam__q--final", q.final);
    b.title = q.final ? "已批改定案" : q.pending ? "待批改（進不去練習機，稍後自動重批，不會判 0 分）" : q.parked ? "已關機保留（作答內容都在，回去要等約 30 秒開機）" : q.visited ? "看過" : "還沒看";
  });
  // 題目
  $("q-title").textContent = `第 ${ex.current + 1} 題／共 ${ex.questions.length} 題`;
  const others = cur.hosts.filter((h) => h !== cur.host);
  $("q-host").textContent = `主機：${cur.host}（在 base 執行 ssh ${cur.host}，做完 exit 回來）${others.length ? `；這一題另有 ${others.join("、")}` : ""}`;
  $("q-text").textContent = cur.final ? "這一題已經批改定案（主機硬碟快不夠時，最久沒回去的題目會先批改再刪除），成績在交卷後顯示。" : cur.text || "練習機準備中，題目稍後顯示…";
  // base
  const b = ex.base;
  const [blabel, blight] = b.ready ? STATE.ready : b.state === "ready" ? ["設定中…", "busy"] : STATE[b.state] || [b.state, "busy"];
  $("base-label").textContent = `base：${blabel}`;
  $("base-light").className = `envcard__light${blight ? ` envcard__light--${blight}` : ""}`;
  // 這一題的主機：開好、也接上 base（改好名稱、base 連得過去）才算可以作答
  const st = cur.final ? null : cur.env;
  let [label, light] = st ? STATE[st.state] || [st.state, "busy"] : ["已定案", ""];
  if (cur.parked && st && ["stopped", "starting", "busy", "unknown"].includes(st.state)) [label, light] = ["已關機保留，正在開機（約 30 秒），你的作答內容都在…", "busy"];
  else if (st?.state === "ready" && !st.attached) [label, light] = ["設定中（接上 base）…", "busy"];
  else if (st?.state === "ready") label = b.ready ? `已就緒，可以 ssh ${cur.host}` : "已就緒（等 base 開好）";
  $("env-label").textContent = `這一題的主機：${label}`;
  $("env-light").className = `envcard__light${light ? ` envcard__light--${light}` : ""}`;
  // 計時暫停的原因最優先（例如練習機服務中斷），再來是補回機器的提醒
  const paused = ex.paused ? `計時已暫停：${ex.paused.reason}。恢復後自動繼續，不用重新整理。` : "";
  const err = [paused, cur.notice || "", b.problem || b.error || cur.problem || (st && st.error) || ""].filter(Boolean).join("\n");
  $("env-error").textContent = err;
  $("env-error").hidden = !err;
  const busySt = [b, st].find((x) => x && STATE[x.state]?.[1] === "busy" && x.log?.length);
  $("env-log").textContent = busySt ? busySt.log.join("\n") : "";
  $("env-log").hidden = !busySt;
  const qBad = !!st && (st.state === "error" || !!cur.problem);
  const bBad = b.state === "error" || !!b.problem;
  $("btn-rebuild").hidden = !qBad;
  $("btn-rebuild-base").hidden = !bBad;
  $("env-actions").hidden = !qBad && !bBad;
  $("btn-prev").disabled = ex.current === 0;
  $("btn-next").disabled = ex.current === ex.questions.length - 1;
  // 終端機：base 就緒就連上，換題不斷線（考生自己 ssh 到各題主機）；base 被關機或重建時才斷
  if (b.ready) {
    if (!wanted) connectTerminal();
  } else if (wanted || !$("term-screen").hidden) {
    disconnectTerminal("base 開好之後，這裡會自動連上終端機。");
  }
}

async function go(i) {
  if (!data?.exam || i === data.exam.current) return;
  await call(`/goto?i=${i}`);
}

// ---------- 成績 ----------
function renderResult(ex, { past = false } = {}) {
  show("result");
  window.scrollTo(0, 0);
  $("clock").hidden = true;
  disconnectTerminal("");
  $("result-kind").textContent = `${past ? `${when(ex.at)}｜` : ""}${ex.label}模擬考試${ex.reason === "時間到" ? "（時間到自動交卷）" : ""}`;
  $("result-back").hidden = !past;
  if (ex.state === "grading") {
    $("result-title").textContent = "批改中…";
    const done = ex.questions.filter((q) => q.final).length;
    $("result-lead").textContent = `已批改 ${done}／${ex.questions.length} 題。需要重開機才算數的題目會自動重開，請稍候，不用重新整理頁面。`;
    for (const id of ["result-domains-wrap", "result-list-wrap", "result-again"]) $(id).hidden = true;
    return;
  }
  const s = ex.summary;
  $("result-title").textContent = `${s.percent} 分｜${s.pass ? "及格" : "未及格"}`;
  $("result-lead").textContent = `及格分數 ${data.passPercent} 分。${s.count} 題中完全答對 ${s.full} 題；每題依通過的步驟比例給分，全部平均。用時 ${Math.max(1, Math.round((ex.finishedAt - ex.startedAt) / 60000))} 分鐘（含批改）。`;
  const dom = $("result-domains");
  dom.replaceChildren();
  for (const d of s.domains) {
    const row = el("div", "exam__domain");
    const bar = el("div", "domain__bar");
    const fill = el("div", "domain__fill");
    fill.style.setProperty("--w", `${d.percent}%`);
    bar.append(fill);
    row.append(el("span", "exam__domain-name", `${d.domain}（${d.count} 題）`), bar, el("span", "exam__domain-pct", `${d.percent} 分`));
    dom.append(row);
  }
  const list = $("result-list");
  list.replaceChildren();
  for (const q of ex.questions) list.append(resultItem(q));
  for (const id of ["result-domains-wrap", "result-list-wrap"]) $(id).hidden = false;
  $("result-again").hidden = past;
  $("result-kept").textContent = ex.kind === "full" ? "這一場的成績已保留在「最近 3 次正式版成績」，回到模擬考試首頁可以再看或刪除。" : "短版不保留成績：回到模擬考試首頁後，這一場的成績就看不到了。";
}

// 一題的成績列：標題、通過步數、領域、可展開的對答案
function resultItem(q) {
  const r = q.result || { passed: 0, total: 0 };
  const ok = r.total && r.passed === r.total;
  const li = el("li", `exam__result${ok ? " exam__result--pass" : ""}`);
  const head = el("div", "exam__result-head");
  const a = el("a", "comp__go", `${q.index + 1}. ${q.title}`);
  a.href = `lab.html?id=${encodeURIComponent(q.labId)}`;
  head.append(a, el("span", "exam__result-score", `${r.passed}／${r.total} 步`));
  li.append(head, el("p", "exam__result-meta", `${q.domain}・${q.competency}${r.note ? `・${r.note}` : ""}`));
  li.append(reviewOf(q, r));
  return li;
}

// 對答案：當場的題目原文、每一步 ✓／✗ 與沒過的原因、到練習模式重做
function reviewOf(q, r) {
  const box = el("details", "exam__review");
  box.append(el("summary", "exam__review-sum", "對答案與檢討"));
  if (q.text) {
    box.append(el("p", "exam__review-label", "這一場的題目"));
    box.append(el("pre", "exam__review-text", q.text));
  }
  if (q.steps?.length) {
    box.append(el("p", "exam__review-label", "每一步"));
    const ol = el("ol", "exam__steps");
    for (const s of q.steps) {
      const mark = s.pass === true ? "pass" : s.pass === false ? "fail" : "none";
      const li = el("li", `exam__step exam__step--${mark}`);
      li.append(el("span", "exam__step-mark", mark === "pass" ? "✓" : mark === "fail" ? "✗" : "－"), el("span", "exam__step-title", s.title));
      const why = mark === "none" ? (r.note || "沒有批改結果") : s.msg;
      if (why && mark !== "pass") li.append(el("p", "exam__step-msg", why));
      ol.append(li);
    }
    box.append(ol);
  }
  const go = el("a", "comp__go", "到練習模式重做這一題（有步驟說明與提示）");
  go.href = `lab.html?id=${encodeURIComponent(q.labId)}`;
  box.append(go);
  // 這一題的能力有學習筆記就加連結（題目→能力代號的對照從 api/labs 來，載入完才補上）
  compOfLab.then((map) => {
    const id = map[q.labId];
    if (!id || !window.LFCS?.hasNote(id)) return;
    const n = el("a", "comp__go", "複習這項能力的學習筆記");
    n.href = `learn/${encodeURIComponent(id)}.html`;
    box.append(n);
  });
  return box;
}

// 題目 id → 能力代號（例如 lfcs-storage-lvm → S1），給成績頁連到學習筆記
const compOfLab = fetch("api/labs")
  .then((r) => (r.ok ? r.json() : []))
  .then((labs) => Object.fromEntries(labs.map((l) => [l.id, l.competencyId])))
  .catch(() => ({}));

// ---------- 終端機 ----------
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
  term.onResize(() => socket && socket.readyState === 1 && socket.send(new TextEncoder().encode(JSON.stringify({ resize: [term.cols, term.rows] }))));
  const refit = () => !$("term-screen").hidden && fit.fit();
  if (window.ResizeObserver) new ResizeObserver(refit).observe($("term-screen"));
  else window.addEventListener("resize", refit);
}

// 分頁代號：斷線後回來接回原本的終端機（同練習頁）
const termSid = sessionStorage.getItem("lp.term") || Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => b.toString(16).padStart(2, "0")).join("");
sessionStorage.setItem("lp.term", termSid);
const REPLAY_MARK = "\x1b]7777;replay\x07"; // 後端說「下一段是補送的舊內容」（server/terminal.js）
let replaying = false; // 正在畫補送的舊內容：終端機的自動回話不能送出去

function connectTerminal() {
  disconnectTerminal("");
  wanted = true;
  $("term-empty").hidden = true;
  $("term-screen").hidden = false;
  $("btn-reconnect").hidden = true;
  ensureTerm();
  fit.fit();
  term.reset();
  term.write("連線到 base…\r\n");
  const proto = location.protocol === "https:" ? "wss" : "ws";
  const ws = new WebSocket(`${proto}://${location.host}/api/exam/terminal?cols=${term.cols}&rows=${term.rows}&sid=${termSid}`);
  socket = ws;
  replaying = false; // 上一條連線可能在補送到一半時斷掉
  ws.binaryType = "arraybuffer";
  let taken = false; // 同一個終端機改在另一個分頁使用（例如複製分頁）：不自動搶回來，等使用者按「重新連線」
  ws.onmessage = (ev) => {
    if (ev.data === REPLAY_MARK) return void (replaying = true);
    if (typeof ev.data === "string" && ev.data.includes("改在另一個分頁使用")) taken = true;
    const data = typeof ev.data === "string" ? ev.data : new Uint8Array(ev.data);
    if (replaying) term.write(data, () => (replaying = false));
    else term.write(data);
  };
  ws.onopen = () => {
    $("term-title").textContent = "ubuntu@base";
    fit.fit();
    term.focus();
  };
  ws.onclose = () => {
    if (socket !== ws) return;
    socket = null;
    wanted = taken; // base 還好好的話，下一次查詢（2 秒內）會自動重連
    if (!taken) term.write("\r\n[終端機連線中斷，自動重新連線中…]\r\n");
    $("btn-reconnect").hidden = false;
  };
}

function disconnectTerminal(message) {
  wanted = false;
  if (socket) {
    socket.onclose = null;
    socket.close();
    socket = null;
  }
  $("btn-reconnect").hidden = true;
  $("term-title").textContent = "終端機";
  $("term-screen").hidden = true;
  $("term-empty").hidden = false;
  if (message) $("term-empty").querySelector("p").textContent = message;
}

// ---------- 輪詢 ----------
async function poll() {
  clearTimeout(pollTimer);
  pollTimer = null;
  const my = ++seq;
  try {
    const r = await fetch("api/exam");
    const body = r.ok ? await r.json() : null;
    if (body && my === seq) render(body);
  } catch {
    /* 網路斷了：下一輪再試 */
  }
  const st = data?.exam?.state;
  if ((st === "active" || st === "grading") && !pollTimer) pollTimer = setTimeout(poll, 2000);
}

function init() {
  $("btn-prev").addEventListener("click", () => go(data.exam.current - 1));
  $("btn-next").addEventListener("click", () => go(data.exam.current + 1));
  $("btn-rebuild").addEventListener("click", async () => {
    if (!confirm("重建這一題？會換一組新的數字、從頭做，這一題目前做的都會消失。")) return;
    await call(`/rebuild?i=${data.exam.current}`);
  });
  $("btn-rebuild-base").addEventListener("click", async () => {
    if (!confirm("重建 base？終端機會斷線，base 上的檔案會消失；各題主機上做的不受影響。")) return;
    disconnectTerminal("重建 base 中…");
    await call("/rebuild?i=base");
  });
  $("btn-submit").addEventListener("click", async () => {
    const left = data.exam.questions.filter((q) => !q.visited).length;
    if (!confirm(`確定交卷？${left ? `還有 ${left} 題沒看過，會以 0 分計。` : ""}交卷後就不能再改。`)) return;
    disconnectTerminal("");
    await call("/submit");
    poll();
  });
  $("btn-abandon").addEventListener("click", async () => {
    if (!confirm("放棄這場模擬考試？不批改、不留成績，所有練習機都會刪除。")) return;
    await call("", "DELETE");
  });
  $("btn-again").addEventListener("click", async () => {
    await call("", "DELETE"); // 關掉這一場的成績頁，回到開考畫面（正式版的成績已記在最近 3 次裡）
  });
  window.addEventListener("hashchange", () => data && render(data));
  $("btn-reconnect").addEventListener("click", () => connectTerminal());
  setInterval(tick, 1000);
  poll();
}
init();

// 考試進行中按導覽列離開：先提醒計時不會停（考試留在後端，回到模擬考試頁可以接著作答）
document.addEventListener("click", (e) => {
  const a = e.target.closest(".nav a");
  if (!a || $("view-exam").hidden || a.getAttribute("aria-current") === "page") return;
  if (!confirm("模擬考試進行中。離開這一頁，計時照樣在走；回到「模擬考試」可以接著作答。確定要離開？")) e.preventDefault();
});
