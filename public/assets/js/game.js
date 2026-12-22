// 角色與成長：頁首頭像、狀態面板、道場頁（dojo.html）。規則在 game-rules.js。
// 角色素材放在 assets/game/，公開版沒有附（授權未確認）：拿不到素材時不出現角色、腰帶、裝備與狀態面板，
// 道場頁只留每日任務、週連續、備份進度（2026-12-22 使用者定：公開版也開放）。
"use strict";

(() => {
  const R = window.GameRules, L = window.LFCS;
  if (!R || !L || !document.currentScript) return;
  const BASE = new URL("../../", document.currentScript.src);
  const url = (p) => new URL(p, BASE).href;
  const mem = new Map();
  let S;
  let canStore = true; // 瀏覽器封鎖網站資料時不能匯入
  try { S = window.localStorage; S.getItem("x"); } catch { canStore = false; S = { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, v) }; }
  const reduce = window.matchMedia("(prefers-reduced-motion: reduce)");
  const ORDER = R.CHARS;
  const $ = (sel, root = document) => root.querySelector(sel);
  const el = (tag, cls, html) => { const e = document.createElement(tag); if (cls) e.className = cls; if (html != null) e.innerHTML = html; return e; };

  let preview = false; // 道場頁「試穿」中
  let items = null; // 裝備圖示（assets/game/items.json）；拿不到就用文字標示
  const DOM_KEY = { 維運部署: "ops", 網路: "net", 儲存: "sto", 基本指令: "eng", 使用者與群組: "usr" };
  let chars = null, g = R.load(S), sum = null, doms = [], ready = { mock: false, real: false }, frame = 0;
  let totals = { notes: 0, labs: 0, challenge: false };
  const ui = {};

  const getJSON = async (p) => { try { const r = await fetch(url(p), { cache: "no-store" }); return r.ok ? await r.json() : null; } catch { return null; } };
  const readLocal = (k) => { try { const v = JSON.parse(S.getItem(k) || "{}"); return v && typeof v === "object" ? v : {}; } catch { return {}; } };

  // ---------- 資料 ----------
  let cache = null; // 伺服器資料：本頁抓一次，勾筆記、過題目時只重算本機紀錄
  async function sync(refetch = true) {
    const noteIds = new Set(L.all().filter((c) => L.hasNote(c.id)).map((c) => c.id));
    if (refetch || !cache) cache = await Promise.all([getJSON("api/labs"), getJSON("api/exam")]);
    const [labs, ex] = cache;
    const real = Array.isArray(labs) ? labs.filter((l) => !l.warmup && l.exam === "LFCS") : null;
    g = R.load(S); // 其他分頁可能剛改過
    if (real) g.labDomain = Object.fromEntries(real.map((l) => [l.id, L.find(l.competencyId)?.domain || ""]));
    const labDomain = g.labDomain || {};
    R.merge(g, {
      checks: L.checkedAll(), noteIds, progress: readLocal("lp.progress.v1"),
      labIds: real ? new Set(real.map((l) => l.id)) : null,
      history: ex && Array.isArray(ex.history) ? ex.history : [],
    });
    if (Object.keys(labDomain).length) R.ensureDaily(g, context(g));
    g.bestWeeks = R.streak(g).best;
    if (!g.char) g.char = "b2";
    totals = { notes: noteIds.size, labs: Object.keys(labDomain).length, challenge: R.challengeDone(g) };
    sum = R.summary(g, totals);
    doms = R.domains(g, L.DOMAINS.map((d) => ({
      name: d.name,
      notes: d.comps.map((c) => c[0]).filter((id) => noteIds.has(id)),
      labs: Object.keys(labDomain).filter((id) => labDomain[id] === d.name),
    })));
    ready = R.readiness(g, sum, totals);
    const up = g.seenBelt >= 0 && sum.belt > g.seenBelt;
    g.seenBelt = Math.max(g.seenBelt, sum.belt);
    R.save(S, g);
    return up;
  }

  // ---------- 每日任務 ----------
  /** 代號 → 領域名稱。練習題清單還沒抓到過時 labDomain 是空的，先不排任務 */
  const context = (x) => ({ noteDomain: Object.fromEntries(L.all().filter((c) => L.hasNote(c.id)).map((c) => [c.id, c.domain])), labDomain: x.labDomain || {} });
  function daily(kind, id) {
    const fresh = R.load(S);
    if (!fresh.labDomain) return; // 還沒同步過
    const t = R.recordDaily(fresh, kind, id, context(fresh));
    if (t && R.save(S, fresh)) toast(`每日任務完成：${R.taskText(t)}`);
  }
  const TASK_PAGE = { note: "learn/", lab: "practice.html", stage: "challenge.html" };
  function dailyHTML() {
    const today = g.daily[R.dayKey()];
    if (!today) return '<p class="gm-note">今天的任務還沒準備好，請重新整理頁面。</p>';
    return `<ul class="gm-tasks">${today.tasks.map((t) => {
      const ok = !!today.done[t];
      return `<li class="gm-task${ok ? " is-done" : ""}"><span class="gm-stamp" aria-hidden="true">${ok ? "済" : ""}</span><a href="${url(TASK_PAGE[t.split(":")[0]])}">${R.taskText(t)}</a><span class="gm-note">${ok ? "完成" : "未完成"}</span></li>`;
    }).join("")}</ul>`;
  }
  const MARK = { done: ["済", "有練"], fill: ["補", "用補簽接上"], now: ["", "本週，還沒練"], none: ["", "沒練"] };
  function streakText(s) {
    if (!s.weeks) return s.best ? `重新開始：完成 1 個每日任務就是第 1 週（最佳紀錄 ${s.best} 週）` : "完成 1 個每日任務，就開始第 1 週";
    return `連續 ${s.weeks} 週（最佳 ${s.best} 週）。${s.thisWeek ? "本週已完成" : "本週還沒練，完成 1 個每日任務就算"}；本月補簽剩 ${s.left} 次。`;
  }
  /** 開著網頁過了午夜：換成新一天的任務 */
  let shownDay = R.dayKey();
  async function checkDay() {
    if (R.dayKey() === shownDay) return;
    shownDay = R.dayKey();
    await sync(false); paintAll();
  }

  // ---------- 畫角色 ----------
  const belt = () => R.BELTS[sum ? sum.belt : 0];
  const sprite = (k = g.char) => (sum && (sum.costume || preview) ? chars[k].full : chars[k].base);
  function shade(hex, k) { const n = parseInt(hex.slice(1), 16); return `rgb(${[n >> 16, (n >> 8) & 255, n & 255].map((c) => Math.round(c * k)).join(",")})`; }
  function draw(cv, sp, rows, scale, crop) {
    const hex = belt().color;
    const [c0, r0, w, h] = crop || [0, 0, sp.w, sp.h];
    cv.width = w * scale; cv.height = h * scale;
    const ctx = cv.getContext("2d");
    for (let y = 0; y < h; y++) {
      const r = rows[r0 + y]; if (!r) continue;
      for (let x = 0; x < w; x++) {
        const k = r[c0 + x]; if (!k || k === ".") continue;
        ctx.fillStyle = k === "W" ? hex : k === "S" ? (hex === "#1C1C1C" ? "#6A6A6A" : shade(hex, 0.72)) : sp.palette[parseInt(k, 36)];
        ctx.fillRect(x * scale, y * scale, scale, scale);
      }
    }
  }
  /** 畫一件物品；ghost＝還沒取得，畫成灰色剪影 */
  function drawItem(cv, it, scale, ghost) {
    cv.width = it.w * scale; cv.height = it.h * scale;
    const ctx = cv.getContext("2d");
    it.rows.forEach((r, y) => { for (let x = 0; x < it.w; x++) {
      const k = r[x]; if (!k || k === ".") continue;
      ctx.fillStyle = ghost ? "#8C8680" : it.palette[parseInt(k, 36)];
      ctx.fillRect(x * scale, y * scale, scale, scale);
    } });
  }
  function headBox(sp) {
    const rows = sp.frames[0], lim = Math.round(sp.h * 0.4);
    let x0 = 1e9, x1 = -1, y0 = 1e9;
    for (let y = 0; y < lim; y++) for (let x = 0; x < sp.w; x++) if (rows[y][x] !== ".") { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); }
    const size = Math.max(x1 - x0 + 1, lim - y0);
    return [Math.max(0, Math.round((x0 + x1) / 2 - size / 2)), y0, size, size];
  }
  const head = (cv, k) => { const sp = sprite(k); draw(cv, sp, sp.frames[0], 1, headBox(sp)); };

  // ---------- 頁首 ----------
  function buildMenu() {
    const menu = $(".nav__menu");
    if (menu && !menu.querySelector('a[href$="dojo.html"]')) {
      const a = el("a", "nav__link", "道場"); a.href = url("dojo.html"); menu.appendChild(a);
    }
  }
  function buildNav() {
    ui.ava = el("button", "nav__btn nav__ava");
    ui.ava.type = "button";
    ui.ava.innerHTML = '<canvas class="nav__ava-img" width="24" height="24"></canvas><span class="nav__belt"></span><span class="nav__ava-txt"></span>';
    ui.ava.addEventListener("click", openDrawer);
    $(".nav__inner").appendChild(ui.ava);
    // 模擬考試作答中不顯示角色（不分心）
    const view = document.getElementById("view-exam");
    if (view) new MutationObserver(() => { paintNav(); if (view.hidden) later(true); }).observe(view, { attributes: true, attributeFilter: ["hidden"] });
  }
  function paintNav() {
    if (!sum || !ui.ava) return;
    const b = belt(), label = sum.full ? "全破" : b.name;
    const exam = document.getElementById("view-exam");
    ui.ava.hidden = g.hidden || (exam && !exam.hidden);
    head($(".nav__ava-img", ui.ava));
    $(".nav__belt", ui.ava).style.background = b.color;
    $(".nav__ava-txt", ui.ava).textContent = label;
    ui.ava.setAttribute("aria-label", `角色狀態：${chars[g.char].name}・${label}`);
  }

  // ---------- 狀態面板 ----------
  function buildDrawer() {
    ui.scrim = el("div", "gm-scrim"); ui.scrim.hidden = true;
    ui.drawer = el("aside", "gm-drawer");
    ui.drawer.hidden = true;
    ui.drawer.setAttribute("role", "dialog");
    ui.drawer.setAttribute("aria-modal", "true");
    ui.drawer.setAttribute("aria-labelledby", "gm-title");
    ui.drawer.innerHTML = `
      <div class="gm-head"><div><h2 id="gm-title" class="gm-title"></h2><p class="gm-sub"></p></div><button type="button" class="btn btn--ghost gm-close" aria-label="關閉">✕</button></div>
      <div class="gm-stage"><canvas class="gm-big"></canvas></div>
      <p class="gm-next"></p><div class="domain__bar gm-bar"><span class="domain__fill"></span></div>
      <section class="gm-sec"><h3>今日任務</h3><div class="gm-daily"></div><p class="gm-note gm-streak"></p></section>
      <section class="gm-sec"><h3>能力評價</h3><div class="gm-doms"></div></section>
      <section class="gm-sec"><h3>準備度</h3><div class="gm-lights"></div></section>
      <section class="gm-sec"><h3>換角色</h3><p class="gm-note">進度共用，只換外觀。</p><div class="gm-pick"></div></section>
      <section class="gm-sec gm-acts"><a class="btn btn--ghost" href="${url("dojo.html")}">到道場看看</a><button type="button" class="btn btn--ghost gm-hide">隱藏角色</button><button type="button" class="btn btn--ghost gm-reset">重置成長進度</button></section>`;
    document.body.append(ui.scrim, ui.drawer);
    ui.scrim.addEventListener("click", closeDrawer);
    $(".gm-close", ui.drawer).addEventListener("click", closeDrawer);
    document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !ui.drawer.hidden && !document.querySelector("dialog[open]")) closeDrawer(); });
    $(".gm-hide", ui.drawer).addEventListener("click", () => setHidden(true));
    $(".gm-reset", ui.drawer).addEventListener("click", askReset);
  }
  function buildToast() {
    ui.toast = el("div", "gm-toast"); ui.toast.setAttribute("role", "status"); ui.toast.hidden = true;
    document.body.appendChild(ui.toast);
  }
  const behind = () => [...document.body.children].filter((x) => x !== ui.scrim && x !== ui.drawer && x !== ui.toast && x.tagName !== "DIALOG" && x.tagName !== "SCRIPT");
  function openDrawer() {
    ui.back = document.activeElement;
    behind().forEach((x) => { x.inert = true; });
    ui.scrim.hidden = ui.drawer.hidden = false;
    paintDrawer();
    $(".gm-close", ui.drawer).focus();
  }
  function closeDrawer() {
    ui.scrim.hidden = ui.drawer.hidden = true;
    behind().forEach((x) => { x.inert = false; });
    if (ui.back && ui.back.isConnected && ui.back.offsetParent) ui.back.focus();
    else ($(".dojo__show:not([hidden])") || $(".nav__brand"))?.focus();
  }
  function paintDrawer() {
    if (!ui.drawer || ui.drawer.hidden) return;
    const b = belt();
    $(".gm-title", ui.drawer).textContent = chars[g.char].name;
    $(".gm-sub", ui.drawer).textContent = `${sum.full ? "全破・" : ""}${b.name}・修煉值 ${sum.points} / ${sum.max}`;
    $(".gm-next", ui.drawer).textContent = R.nextStep(sum);
    const lo = R.BELTS[sum.belt].need, hi = sum.belt < 4 ? R.BELTS[sum.belt + 1].need : sum.max;
    $(".gm-bar .domain__fill", ui.drawer).style.width = `${sum.belt >= 4 ? 100 : Math.min(100, Math.round(((sum.points - lo) / (hi - lo)) * 100))}%`;
    $(".gm-daily", ui.drawer).innerHTML = dailyHTML();
    $(".gm-streak", ui.drawer).textContent = streakText(R.streak(g));
    $(".gm-doms", ui.drawer).innerHTML = doms.map((d) => `<div class="gm-dom"><span>${d.name}</span><div class="domain__bar"><span class="domain__fill" style="width:${d.score}%"></span></div><span>${d.score}</span></div>`).join("");
    const light = (ok, q, why) => `<p class="gm-light"><span class="gm-dot ${ok ? "is-ok" : ""}" aria-hidden="true"></span>${q}：<b>${ok ? "可以了" : "還沒"}</b><span class="gm-note">（${why}）</span></p>`;
    $(".gm-lights", ui.drawer).innerHTML = light(ready.mock, "可以考模擬考試了嗎", "練習題通過過半") + light(ready.real, "可以考正式考試了嗎", "最近 2 場模擬考試（正式版）都及格");
    const pick = $(".gm-pick", ui.drawer);
    const had = pick.contains(document.activeElement) ? document.activeElement.dataset.k : null;
    pick.textContent = "";
    for (const k of ORDER) {
      const btn = el("button", "gm-char"); btn.type = "button";
      btn.setAttribute("aria-pressed", String(k === g.char));
      const cv = el("canvas"); head(cv, k);
      btn.append(cv, chars[k].name);
      btn.dataset.k = k;
      btn.addEventListener("click", () => { setPref("char", k); paintAll(); });
      pick.appendChild(btn);
      if (had === k) btn.focus();
    }
    animate();
  }

  // ---------- 隱藏、重置、提示 ----------
  function setPref(key, val) { const fresh = R.load(S); fresh[key] = val; R.save(S, fresh); g[key] = val; }
  function setHidden(on) {
    setPref("hidden", on);
    paintAll();
    if (on) closeDrawer();
    toast(on ? "角色已隱藏。到「道場」可以再打開。" : "角色已顯示。");
  }
  function askReset() {
    const d = el("dialog", "gm-dialog");
    d.setAttribute("aria-labelledby", "gm-r1");
    d.innerHTML = `<h2 id="gm-r1">重置成長進度？</h2>
      <p>會清掉：腰帶、修煉值、裝備、闖關紀錄、每日任務印記與週連續。<br>不會清：筆記的「讀完了」、練習題紀錄、模擬考試成績；角色選擇也保留。</p>
      <p>重置之後，只有<b>重置以後</b>才讀完的筆記、通過的練習題與模擬考試會重新算。</p>
      <div class="gm-acts"><button type="button" class="btn btn--ghost" value="no">取消</button><button type="button" class="btn btn--primary" value="go">繼續</button></div>`;
    document.body.appendChild(d);
    const done = () => { d.close(); d.remove(); };
    d.addEventListener("cancel", () => d.remove());
    $('[value="no"]', d).addEventListener("click", done);
    $('[value="go"]', d).addEventListener("click", () => {
      d.innerHTML = `<h2 id="gm-r1">再確認一次</h2><p>請輸入「重置」兩個字：</p><input class="gm-input" aria-label="輸入重置">
        <div class="gm-acts"><button type="button" class="btn btn--ghost" value="no">取消</button><button type="button" class="btn btn--primary" value="ok" disabled>重置</button></div>`;
      const ok = $('[value="ok"]', d), input = $(".gm-input", d);
      input.addEventListener("input", () => { ok.disabled = input.value.trim() !== "重置"; });
      $('[value="no"]', d).addEventListener("click", done);
      ok.addEventListener("click", async () => {
        g = R.reset(g); R.save(S, g); done();
        await sync(); paintAll(); toast("成長進度已重置。");
      });
      input.focus();
    });
    d.showModal();
  }

  // ---------- 匯出／匯入 ----------
  /** 請瀏覽器不要自動清掉紀錄（只是輔助，不保證；非 https 或舊瀏覽器沒有這個功能） */
  function keepStorage() {
    if (keepStorage.asked) return;
    keepStorage.asked = true;
    navigator.storage?.persist?.().catch(() => {});
  }
  async function exportFile() {
    await sync(false);
    keepStorage();
    const a = el("a");
    a.href = URL.createObjectURL(new Blob([JSON.stringify(R.exportData(S), null, 1)], { type: "application/json" }));
    a.download = `opskata-progress-${R.dayKey().replaceAll("-", "")}.json`;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 10000);
    toast("進度檔已匯出，請收好這個檔案。");
  }
  async function importFile(file) {
    if (!file) return;
    const say = (text) => { $(".dojo__io-msg", ui.dojo).textContent = text; };
    say("");
    if (!canStore) return say("這個瀏覽器目前不允許網站存資料，沒辦法匯入。");
    if (file.size > 2e6) return say("檔案太大，不像是進度檔，沒有匯入。");
    let res;
    try { res = R.parseBackup(await file.text()); } catch { res = { error: "檔案讀取失敗。" }; }
    if (res.error) return say(`${res.error}原有進度沒有變動。`);
    const { data, skipped } = res, n = (o) => Object.keys(o).length;
    const d = el("dialog", "gm-dialog");
    d.setAttribute("aria-labelledby", "gm-i1");
    d.innerHTML = `<h2 id="gm-i1">匯入這份進度？</h2>
      <p>${data.exportedAt ? `匯出時間：${new Date(data.exportedAt).toLocaleString("zh-TW")}<br>` : ""}筆記 ${n(data.game.notes)} 份、練習題 ${n(data.game.labs)} 題、闖關 ${n(data.game.stages)} 關、有完成每日任務的日子 ${R.doneDays(data.game)} 天。</p>
      <p>會和這個瀏覽器的進度<b>合併</b>：兩邊完成的都保留，同一項取較好的成績。週連續會照合併後的紀錄重算，最佳紀錄不會下降。</p>
      ${skipped ? `<p>檔案裡有 ${skipped} 筆格式不對，會略過。</p>` : ""}
      ${g.resetAt ? "<p>你重置過成長進度：如果這是重置以前匯出的檔案，舊進度會跟著回來。</p>" : ""}
      <div class="gm-acts"><button type="button" class="btn btn--ghost" value="no">取消</button><button type="button" class="btn btn--primary" value="go">合併匯入</button></div>`;
    document.body.appendChild(d);
    const done = () => { d.close(); d.remove(); };
    d.addEventListener("cancel", () => d.remove());
    $('[value="no"]', d).addEventListener("click", done);
    $('[value="go"]', d).addEventListener("click", async () => {
      done();
      if (!R.applyBackup(S, data)) return say("瀏覽器存不下這份進度，已還原成匯入前的樣子。");
      keepStorage();
      await sync(false); paintAll();
      say(`匯入完成${skipped ? `，略過 ${skipped} 筆格式不對的紀錄` : ""}。`);
    });
    d.showModal();
  }
  function toast(text) {
    if (!ui.toast) return; // 畫面還沒建好
    ui.toast.textContent = text; ui.toast.hidden = false;
    clearTimeout(toast.t); toast.t = setTimeout(() => { ui.toast.hidden = true; }, 4000);
  }

  // ---------- 道場頁 ----------
  // 這兩區不需要角色素材，公開版也有
  const PRACTICE = `
        <h2 class="dojo__h">今日任務</h2><p class="gm-note">每天 3 個，午夜換新。完成會蓋印記，不加修煉值；當週完成任 1 個，那一週就算有練。</p>
        <div class="gm-daily dojo__daily"></div>
        <h2 class="dojo__h">週連續</h2><p class="gm-note dojo__streak"></p>
        <ol class="dojo__weeks" aria-label="最近 8 週"></ol>
        <p class="gm-note">漏掉的週會自動用補簽接上（每月 2 次，接上但不加週數）；補簽不夠就重新開始算，其他進度不受影響。</p>`;
  const BACKUP = `
        <h2 class="dojo__h">備份進度</h2><p class="gm-note">進度只存在這個瀏覽器，清掉瀏覽器資料就沒了。匯出的檔案包含成長紀錄、筆記的「讀完了」和練習題成績；換電腦或換瀏覽器時再匯入。</p>
        <div class="gm-acts"><button type="button" class="btn btn--ghost dojo__export">匯出進度</button><button type="button" class="btn btn--ghost dojo__import">匯入進度</button><input type="file" class="dojo__file" accept=".json,application/json" aria-label="選擇進度檔" hidden></div>
        <p class="gm-note dojo__io-msg" role="status"></p>`;
  function paintDojo() {
    const box = document.getElementById("dojo");
    if (!box) return;
    if (!ui.dojo) {
      box.innerHTML = !chars ? PRACTICE.replace("，不加修煉值", "") + BACKUP : `
        <div class="dojo__stage"><div class="dojo__bg"></div><div class="dojo__plaque" hidden>全破</div><div class="dojo__names" role="img"></div><div class="dojo__aura"></div><canvas class="dojo__char"></canvas><canvas class="dojo__taiko" role="img" aria-label="大太鼓（混合魔王關過關）" hidden></canvas><p class="dojo__try-tag" hidden>試穿中・黑帶解鎖</p></div>
        <p class="dojo__status"></p>
        ${PRACTICE}
        <h2 class="dojo__h">裝備欄</h2><p class="gm-note">各領域練習題通過 30% 得木製、60% 鐵製、90% 金製。</p>
        <ul class="dojo__gear"></ul>
        <h2 class="dojo__h">道場擺設</h2><p class="gm-note">闖關挑戰每過一關牆上掛一塊名札（有計時、3 顆愛心都在就鑲金邊），混合魔王關過關擺上大太鼓。某領域 2 關都過，裝備加 ★；2 關都是金邊，變成 ★★ 並發光。</p>
        <p class="gm-note dojo__tally"></p>
        ${BACKUP}
        <div class="gm-acts"><button type="button" class="btn btn--primary dojo__open">打開狀態面板</button><button type="button" class="btn btn--ghost dojo__try">試穿全破造型（5 秒）</button><button type="button" class="btn btn--ghost dojo__show" hidden>顯示角色</button></div>`;
      const file = $(".dojo__file", box);
      $(".dojo__export", box).addEventListener("click", exportFile);
      $(".dojo__import", box).addEventListener("click", () => file.click());
      file.addEventListener("change", () => { const f = file.files[0]; file.value = ""; importFile(f); });
      ui.dojo = box;
      if (!chars) $(".hero__lead").textContent = "每天完成小任務，累積週連續；進度也可以在這裡備份。";
    }
    const st = R.streak(g);
    $(".dojo__daily", box).innerHTML = dailyHTML();
    $(".dojo__streak", box).textContent = streakText(st);
    $(".dojo__weeks", box).innerHTML = st.marks.map((m) => `<li class="dojo__week is-${m.state}"><span class="gm-stamp" aria-hidden="true">${MARK[m.state][0]}</span><span>${m.label}</span><span class="visually-hidden">${MARK[m.state][1]}</span></li>`).join("");
    if (!chars) return;
    if (!ui.stage) {
      ui.stage = $(".dojo__stage", box);
      $(".dojo__open", box).addEventListener("click", openDrawer);
      $(".dojo__try", box).addEventListener("click", () => {
        preview = true; paintDojo();
        clearTimeout(ui.tryT); ui.tryT = setTimeout(() => { preview = false; paintDojo(); }, 5000);
      });
      $(".dojo__show", box).addEventListener("click", () => setHidden(false));
    }
    const night = (() => { const h = new Date().getHours(); return h < 6 || h >= 18; })();
    const bg = $(".dojo__bg", box);
    bg.style.backgroundImage = `url("${url(`assets/game/dojo-${night ? "night" : "day"}.jpg`)}")`;
    bg.classList.toggle("is-night", night);
    $(".dojo__aura", box).style.setProperty("--aura", sum.full ? "#F2C230" : belt().color);
    $(".dojo__aura", box).classList.toggle("is-gold", sum.full);
    $(".dojo__plaque", box).hidden = !sum.full;
    $(".dojo__try", box).hidden = sum.costume;
    $(".dojo__try", box).disabled = preview;
    $(".dojo__try-tag", box).hidden = !preview || sum.costume;
    $(".dojo__status", box).textContent = `${chars[g.char].name}・${sum.full ? "全破・" : ""}${belt().name}・修煉值 ${sum.points} / ${sum.max}。${R.nextStep(sum)}`;
    // 名札與大太鼓（items.json 沒有時用文字色塊代替）
    const names = $(".dojo__names", box), got = R.STAGES.filter((id) => g.stages[id]), gold = got.filter((id) => g.stages[id].gold).length;
    names.textContent = "";
    names.hidden = !got.length;
    names.setAttribute("aria-label", `名札 ${got.length} 塊，其中金邊 ${gold} 塊`);
    for (const id of got) {
      const it = items && items[g.stages[id].gold ? "plaque-gold" : "plaque"];
      const tag = el(it ? "canvas" : "span", `dojo__name${g.stages[id].gold ? " is-gold" : ""}`);
      if (it) drawItem(tag, it, 2);
      names.appendChild(tag);
    }
    const taiko = $(".dojo__taiko", box);
    taiko.hidden = !(g.stages.boss && items?.taiko);
    if (!taiko.hidden) drawItem(taiko, items.taiko, 3);
    $(".dojo__tally", box).textContent = `目前過了 ${got.length} / ${R.STAGES.length} 關，金邊名札 ${gold} 塊${g.stages.boss ? "，大太鼓已擺上" : ""}。`;
    const TIER = { 木: "wood", 鐵: "iron", 金: "gold" };
    const itemOf = (d) => items && items[`${DOM_KEY[d.name]}-${TIER[R.gear(d.labRatio)] || "wood"}`];
    $(".dojo__gear", box).innerHTML = doms.map((d) => {
      const t = R.gear(d.labRatio);
      const icon = itemOf(d) ? `<canvas class="dojo__item${t ? "" : " is-ghost"}" role="img" aria-label="${t ? `${t}製裝備` : "還沒取得裝備"}"></canvas>` : `<span class="dojo__icon">${t || "？"}</span>`;
      const n = R.domainStars(g, DOM_KEY[d.name]), why = n === 2 ? "這個領域兩關都是金邊" : "這個領域兩關都過了";
      const star = n ? ` <b class="dojo__star" role="img" title="${why}" aria-label="${n} 顆星，${why}">${"★".repeat(n)}</b>` : "";
      return `<li class="dojo__slot ${t ? `is-${TIER[t]}` : ""}${n === 2 ? " is-star" : ""}">${icon}<span>${d.name}${t ? `・${t}` : ""}${star}</span><span class="gm-note">${d.labsDone} / ${d.labsTotal} 題</span></li>`;
    }).join("");
    box.querySelectorAll(".dojo__slot").forEach((li, i) => {
      const cv = li.querySelector(".dojo__item");
      if (cv) drawItem(cv, itemOf(doms[i]), 2, !R.gear(doms[i].labRatio));
    });
    $(".dojo__show", box).hidden = !g.hidden;
    animate();
  }

  function animate() {
    if (!chars) return;
    const f = reduce.matches ? 0 : frame;
    const sp = sprite();
    if (ui.drawer && !ui.drawer.hidden) draw($(".gm-big", ui.drawer), sp, sp.frames[f], 4);
    if (ui.dojo) {
      const cv = $(".dojo__char", ui.dojo), h = $(".dojo__stage", ui.dojo).clientHeight;
      draw(cv, sp, sp.frames[f], Math.max(2, Math.round((h * 0.42) / sp.h)));
    }
  }
  function paintAll() { paintNav(); paintDrawer(); paintDojo(); document.dispatchEvent(new Event("gm-paint")); }

  // 闖關頁畫自己的角色用（角色素材沒有或角色隱藏時回 null）
  window.GameArt = {
    has: () => !!chars,
    player: () => (chars && sum && !g.hidden ? sprite() : null),
    draw: (cv, sp, f, scale) => draw(cv, sp, sp.frames[f], scale),
    refresh: () => later(),
    cleared: (id) => { daily("stage", id); keepStorage(); },
  };

  // 這一頁勾了「讀完了」或練習題驗證通過：馬上重算（有升級就提示）
  function later(refetch = false) {
    clearTimeout(later.t);
    later.t = setTimeout(async () => { if (!ui.toast) return; const up = await sync(refetch); paintAll(); if (up) levelUp(); }, 200);
  }
  /** 沒有角色素材的版本看不到腰帶，不提示升級 */
  function levelUp() { if (chars) toast(`升級了：${belt().name}！`); }
  for (const [obj, fn] of [[L, "setChecked"], [window.LabProgress, "record"]]) {
    if (!obj || typeof obj[fn] !== "function") continue;
    const orig = obj[fn];
    obj[fn] = function (...args) {
      const r = orig.apply(this, args);
      const passed = fn === "record" && Number(args[1]?.total) > 0 && Number(args[1].passed) === Number(args[1].total);
      // 先對照每日任務，再更新成長紀錄（要分得出筆記是不是第一次讀完）
      if (passed) daily("lab", args[0]);
      if (fn === "setChecked" && args[1]) daily("note", args[0]);
      if (passed || args[1] === true) keepStorage();
      if (fn === "record") {
        const fresh = R.load(S), labIds = fresh.labDomain ? new Set(Object.keys(fresh.labDomain)) : null;
        if (labIds && R.recordPass(fresh, args[0], args[1], labIds)) R.save(S, fresh);
      }
      later();
      return r;
    };
  }

  // ---------- 開始 ----------
  document.addEventListener("DOMContentLoaded", async () => {
    if (!$(".nav__inner")) return;
    [chars, items] = await Promise.all([getJSON("assets/game/chars.json"), getJSON("assets/game/items.json")]);
    if (!chars || !ORDER.every((k) => chars[k])) chars = null;
    buildMenu(); buildToast();
    if (chars) { buildNav(); buildDrawer(); }
    const up = await sync();
    paintAll();
    if (up) levelUp();
    setInterval(() => { if (reduce.matches) return; frame = (frame + 1) % 4; animate(); }, 450);
    setInterval(checkDay, 30000);
    window.addEventListener("resize", () => ui.dojo && animate());
    // 其他分頁勾了筆記或過了題目：回到這一頁時重算
    document.addEventListener("visibilitychange", async () => {
      if (document.visibilityState !== "visible") return;
      const up2 = await sync(); paintAll();
      if (up2) levelUp();
    });
  });
})();
