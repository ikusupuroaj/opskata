// 闖關挑戰頁（challenge.html）的畫面。過關、計分、時限規則在 challenge-rules.js；過關紀錄格式在 game-rules.js。
"use strict";

(() => {
  const Q = window.ChallengeRules, R = window.GameRules, L = window.LFCS;
  const $ = (id) => document.getElementById(id);
  const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text !== undefined) n.textContent = text; return n; };
  const root = $("chal"), box = $("chal-box"), foot = $("chal-foot"), go = $("chal-go"), arena = $("arena"), live = $("chal-live");
  const reduce = window.matchMedia("(prefers-reduced-motion: reduce)");
  const mem = new Map();
  let store;
  try { store = window.localStorage; store.getItem("x"); } catch { store = { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, v) }; }

  const DOMAIN = { ops: ["維運部署", "殭屍行程"], net: ["網路", "封包風暴大蛇"], sto: ["儲存", "爆滿史萊姆"], usr: ["使用者與群組", "權限竊賊"], eng: ["基本指令", "記憶體洩漏巨像"] };
  const stageInfo = (id) => {
    if (id === "boss") return { key: "boss", title: "混合魔王關", foe: "核心恐慌龍" };
    const [key, level] = id.split("-");
    return { key, title: `${DOMAIN[key][0]} 第 ${level} 關`, foe: DOMAIN[key][1] };
  };
  const SECTION = { exam: "這項能力考什麼", concept: "觀念", commands: "常用指令與設定檔", steps: "實作步驟", persist: "讓設定撐過重開機", trouble: "常見錯誤", docs: "考場上查哪裡", rhel: "RHEL 系差異", quiz: "自我檢查", practice: "去練習" };
  const KEYMAP = { Digit1: 0, Digit2: 1, Digit3: 2, Digit4: 3, Numpad1: 0, Numpad2: 1, Numpad3: 2, Numpad4: 3 };
  const ANY_SKIP = /^(Tab|Shift|Control|Alt|Meta|CapsLock|Escape|Arrow(Up|Down|Left|Right)|Page(Up|Down)|Home|End|F\d{1,2}|ContextMenu|Fn|Dead|Unidentified)$/;

  const bank = {};
  let monsters = null, stage = "ops-1", qs = [], run = null, turn = null;
  let tick = 0, practice = false, relax = false, frame = 0;
  let anyAt = 0, footAt = 0; // anyAt：「繼續」可用任意鍵的起算時間（0＝不行）；footAt：底部按鈕出現的時間

  // ---------- 戰鬥畫面 ----------
  function paintMonster(cv, m) {
    cv.width = m.w; cv.height = m.h;
    const ctx = cv.getContext("2d");
    m.frames[0].forEach((row, y) => { for (let x = 0; x < m.w; x++) {
      const k = row[x]; if (!k || k === ".") continue;
      ctx.fillStyle = m.palette[parseInt(k, 36)];
      ctx.fillRect(x, y, 1, 1);
    } });
  }
  function drawMe() {
    const sp = window.GameArt?.player(), cv = $("me-cv");
    cv.hidden = !sp;
    if (sp) window.GameArt.draw(cv, sp, reduce.matches ? 0 : frame, Math.max(1, Math.round((arena.clientHeight * 0.42) / sp.h)));
  }
  function drawArena() {
    drawMe();
    const info = stageInfo(stage), m = monsters?.[info.key], cv = $("foe-cv"), H = arena.clientHeight;
    $("foe-name").textContent = info.foe;
    cv.hidden = !m;
    if (m) {
      paintMonster(cv, m);
      const sp = window.GameArt?.player(), k = Math.max(1, Math.round((H * 0.42) / (sp ? sp.h : 60)));
      const h = Math.min(m.h * k * 1.5, H * 0.78, H - 52);
      cv.style.height = `${h}px`; cv.style.width = `${(h * m.w) / m.h}px`;
    }
    arena.classList.toggle("is-alert", stage === "boss");
  }
  function bars() {
    $("me-hp").style.width = `${run ? (run.hearts / Q.HEARTS) * 100 : 100}%`;
    $("foe-hp").style.width = `${run ? (run.hp / run.total) * 100 : 100}%`;
  }
  const restart = (node, cls) => { node.classList.remove(cls); void node.offsetWidth; node.classList.add(cls); };
  const fighter = (who) => arena.querySelector(`.arena__fighter--${who}`);
  function fx(att, def, text) {
    restart(fighter(att), "is-atk");
    setTimeout(() => {
      restart(fighter(def), "is-hit");
      const pop = $("arena-pop");
      pop.textContent = text;
      restart(pop, "is-show");
      clearTimeout(fx.t); fx.t = setTimeout(() => pop.classList.remove("is-show"), 900);
      bars();
    }, reduce.matches ? 0 : 180);
  }
  const resetArena = () => { for (const who of ["me", "foe"]) fighter(who).classList.remove("is-down", "is-atk", "is-hit"); bars(); };

  // ---------- 選關 ----------
  function paintStages() {
    const g = R.load(store), bar = $("chal-stages");
    const had = bar.contains(document.activeElement) ? document.activeElement.dataset.id : null;
    bar.textContent = "";
    for (const id of R.STAGES) {
      const b = el("button", "chal__stage"), done = g.stages[id];
      b.type = "button";
      b.dataset.id = id;
      b.textContent = `${stageInfo(id).title}${done ? (done.gold ? " ★" : " ✓") : ""}`;
      b.setAttribute("aria-pressed", String(id === stage));
      b.setAttribute("aria-label", `${stageInfo(id).title}${done ? (done.gold ? "，已過關（金邊）" : "，已過關") : ""}`);
      b.addEventListener("click", () => pick(id));
      bar.appendChild(b);
      if (had === id) b.focus();
    }
  }
  function pick(id) {
    clearInterval(tick);
    stage = id; qs = Q.stageQuestions(bank, id); run = turn = null;
    paintStages(); resetArena(); drawArena(); intro();
    const on = $("chal-stages").querySelector('[aria-pressed="true"]');
    on?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }
  // 開打前：先讓玩家選要不要計時，按下去才開始算時間
  function intro() {
    const info = stageInfo(stage), chains = qs.filter((q) => q.chain).length;
    box.textContent = "";
    if (!qs.length) { box.append(el("p", "gm-note", "這一關的題庫讀不到，請重新整理頁面。")); return setFoot(null); }
    box.append(
      el("h2", "chal__title", `${info.title}：${info.foe}`),
      el("p", "chal__lead", `共 ${qs.length} 題${chains ? `（含 ${chains} 題連續指令）` : ""}，${Q.HEARTS} 顆愛心。不用連續答對，每一題都答對一次就打倒怪物；答錯的題會排到最後再出一次。`),
      el("p", "gm-note", `一般題每題 ${Q.limit({}, relax)} 秒${chains ? `，連續指令每一段 ${Q.limit({ chain: true }, relax)} 秒` : ""}；時間到算答錯。${practice ? "（練習模式：不計時，過關照算，但拿不到金邊 ★）" : ""}`),
      options(intro), keyhint(),
    );
    box.scrollTop = 0;
    setFoot("開始挑戰", start, false);
  }
  // 滑鼠與觸控：雙擊的第二下、畫面剛出現時的點擊不算（避免連點打到下一個畫面）；鍵盤的 e.detail 是 0，不受影響
  const stray = (e, shown) => !!e.detail && (e.detail > 1 || Date.now() - shown < 350);
  function options(redo) {
    const wrap = el("div", "chal__opts-row"), shown = Date.now();
    for (const [key, label, on, set] of [["p", "練習模式（不計時、沒有金邊）", practice, (v) => { practice = v; if (v && run) run.practiced = true; }], ["r", "放寬時間（1.5 倍）", relax, (v) => { relax = v; }]]) {
      const l = el("label"), c = el("input");
      c.type = "checkbox"; c.checked = on; c.id = `chal-opt-${key}`;
      c.addEventListener("change", () => { set(c.checked); redo(); $(`chal-opt-${key}`)?.focus({ preventScroll: true }); });
      l.addEventListener("click", (e) => { if (stray(e, shown)) e.preventDefault(); });
      l.append(c, ` ${label}`);
      wrap.append(l);
    }
    return wrap;
  }
  const keyhint = () => el("p", "chal__keyhint", "鍵盤：按 1～4 選答案，答完按任意鍵繼續（中文輸入法開著也可以）");

  // ---------- 底部固定按鈕列 ----------
  function setFoot(label, fn, any) {
    footAt = Date.now();
    anyAt = label && any ? footAt : 0;
    $("chal-hint").textContent = anyAt ? "按任意鍵繼續" : "Enter";
    foot.hidden = !label;
    go.onclick = fn ? (e) => { if (e.detail > 1) return; fn(); } : null; // 雙擊的第二下不算
    if (label) { go.textContent = label; go.focus({ preventScroll: true }); }
  }

  // ---------- 出題 ----------
  function start() {
    run = Q.create(qs.length); run.practiced = practice; // 打到一半開過練習模式也算，整場不給金邊
    run.t0 = Date.now(); run.wrong = [];
    resetArena(); ask();
  }
  function hud() {
    const h = el("div", "chal__hud");
    const hearts = el("span", "chal__hearts");
    hearts.setAttribute("role", "img");
    hearts.setAttribute("aria-label", `愛心剩 ${run.hearts} 顆`);
    hearts.append("❤".repeat(run.hearts), el("i", "", "♡".repeat(Q.HEARTS - run.hearts)));
    const dots = el("span", "chal__dots");
    dots.setAttribute("role", "img");
    dots.setAttribute("aria-label", `已打到對手 ${run.done.size} 題、待重出 ${[...run.retry].filter((i) => !run.done.has(i)).length} 題`);
    qs.forEach((_, i) => dots.append(run.done.has(i) ? el("b", "is-ok", "●") : run.retry.has(i) ? el("b", "is-re", "↻") : el("b", "", "○")));
    h.append(hearts, dots, el("span", "", `對手體力 ${run.hp} / ${run.total}`), el("span", "", `連擊 ${run.combo}`), el("span", "", `分數 ${run.score}`));
    return h;
  }
  function ask() {
    const q = qs[run.i];
    turn = { q, t0: Date.now(), step: 0, parts: [], miss: false, why: null, spent: 0, last: 0 };
    setFoot(null);
    q.chain ? showStep(true) : showQuestion(true);
  }
  function head(q) {
    const tbar = el("div", "chal__tbar");
    tbar.id = "chal-tbar";
    tbar.style.visibility = practice ? "hidden" : "";
    tbar.append(el("i"));
    const title = el("h2", "chal__q", q.q);
    title.tabIndex = -1;
    const out = [hud(), tbar];
    if (run.retry.has(run.i)) out.push(el("p", "chal__retry", "↻ 剛才答錯的題回來了，答對才能打到怪物"));
    out.push(title);
    return out;
  }
  function choices(opts, onPick) {
    const list = el("div", "chal__opts"), shown = Date.now();
    opts.forEach((o, k) => {
      const b = el("button", "chal__opt");
      b.type = "button";
      b.setAttribute("aria-keyshortcuts", String(k + 1));
      const key = el("kbd", "", String(k + 1));
      key.setAttribute("aria-hidden", "true");
      b.append(key, el("span", "", o));
      b.addEventListener("click", (e) => { if (!stray(e, shown)) onPick(k); });
      list.append(b);
    });
    return list;
  }
  const focusQuestion = () => box.querySelector(".chal__q")?.focus({ preventScroll: true });
  function showQuestion(fresh) {
    const q = turn.q;
    box.textContent = "";
    box.append(...head(q), choices(q.opts, answer), keyhint(), options(() => showQuestion(false)));
    box.scrollTop = 0;
    if (fresh) focusQuestion();
    timer(() => answer(-1), Q.limit(q, relax));
  }
  function term(parts, gaps, cursor) {
    const t = el("div", "chal__term");
    t.append("$ ");
    parts.forEach((p, i) => {
      t.append(gaps[i] || "");
      if (p.bad !== undefined) t.append(el("s", "", p.bad), " ");
      t.append(el("b", "", p.text));
    });
    if (cursor) t.append(parts.length ? gaps[parts.length] || " " : "", el("u", "", "▌"));
    return t;
  }
  function showStep(fresh) {
    const q = turn.q, st = q.steps[turn.step];
    box.textContent = "";
    box.append(...head(q), term(turn.parts, Q.joiners(q), true));
    if (turn.why) box.append(turn.why);
    box.append(choices(st.opts, pickPart), keyhint(), options(() => showStep(false)));
    if (fresh) box.scrollTop = 0;
    if (fresh) focusQuestion();
    else box.querySelector(".chal__opt")?.focus({ preventScroll: true });
    timer(() => pickPart(-1), Q.limit(q, relax));
  }
  // 用掉的時間記在 turn.spent（毫秒）：切換放寬時間會重畫題目，但倒數接著算，不會重來
  function timer(onOut, secs) {
    clearInterval(tick);
    if (practice) { turn.last = 0; return; }
    turn.last ||= Date.now();
    let warned = false;
    const step = () => {
      const now = Date.now();
      if (!root.inert) turn.spent += now - turn.last; // 打開角色狀態面板時暫停計時
      turn.last = now;
      const bar = $("chal-tbar");
      if (!bar) return clearInterval(tick);
      const left = secs - turn.spent / 1000;
      bar.firstChild.style.width = `${Math.max(0, (left / secs) * 100)}%`;
      const low = left < secs * 0.3;
      bar.classList.toggle("is-low", low);
      if (low && !warned) { warned = true; live.textContent = "時間快到了"; }
      if (left <= 0) { clearInterval(tick); onOut(); }
    };
    tick = setInterval(step, 100);
    step(); // 重畫當下就先算一次：連續快速切換時，等不到下一個 0.1 秒也照樣會到期
  }

  // ---------- 作答 ----------
  function pickPart(k) {
    clearInterval(tick);
    const q = turn.q, st = q.steps[turn.step], ok = k === st.a, right = st.opts[st.a];
    if (ok) { turn.parts.push({ text: right }); turn.why = null; live.textContent = `這一段答對了：${right}`; }
    else {
      turn.miss = true;
      Q.loseHeart(run);
      fx("foe", "me", "-❤");
      turn.parts.push({ text: right, bad: k < 0 ? "（時間到）" : st.opts[k] });
      turn.why = el("div", "chal__why");
      turn.why.append("✗ 這一段應該是 ", el("code", "", right), `：${st.why}`);
      live.textContent = turn.why.textContent;
    }
    turn.step++;
    turn.spent = turn.last = 0; // 下一段重新計時
    const mine = () => { const gaps = Q.joiners(q); return turn.parts.map((p, i) => (gaps[i] || "") + (p.bad ?? p.text)).join(""); };
    if (run.hearts <= 0) return feedback(false, `${mine()} …（愛心用完）`, q.fullCmd, true);
    if (turn.step < q.steps.length) return showStep(false);
    feedback(!turn.miss, mine(), q.fullCmd, turn.miss);
  }
  function answer(k) {
    clearInterval(tick);
    const q = turn.q, ok = k === q.a;
    box.querySelector(".chal__opts").classList.add("is-done");
    box.querySelectorAll(".chal__opt").forEach((b, i) => {
      b.disabled = true;
      const mark = i === q.a ? "✓ 正確" : i === k ? "✗ 你選的" : "";
      if (!mark) return;
      b.classList.add(i === q.a ? "is-ok" : "is-ng");
      b.append(el("em", "", mark));
    });
    if (!ok) Q.loseHeart(run);
    feedback(ok, k < 0 ? "（時間到，沒有作答）" : q.opts[k], q.opts[q.a], false);
  }
  function sourceLine(src) {
    const s = Q.source(src), line = el("div", "chal__src");
    const a = el("a", "", s.lab ? "做這一題練習" : "看筆記");
    a.href = s.lab ? `lab.html?id=${encodeURIComponent(s.lab)}` : `learn/${s.note}.html#${s.anchor}`;
    a.target = "_blank"; a.rel = "noopener"; // 另開分頁，闖關進度不會丟掉
    line.append(s.lab ? `出處：練習題 ${s.lab}　` : `出處：${s.note} ${L.find(s.note)?.zh || ""}・${SECTION[s.anchor] || s.anchor}　`, a);
    return line;
  }
  function feedback(ok, mine, right, noFx) {
    const q = turn.q;
    Q.resolve(run, ok, { used: (Date.now() - turn.t0) / 1000, limit: Q.limit(q, relax) * (q.chain ? q.steps.length : 1), practice });
    if (!ok) run.wrong.push({ q: q.q, mine, right, exp: q.exp, src: q.src });
    if (noFx) bars(); else if (ok) fx("me", "foe", run.combo > 1 ? `${run.combo} 連擊！` : "命中！"); else fx("foe", "me", "-❤");
    const state = Q.status(run);
    if (state !== "play") { const r = run; setTimeout(() => { if (run === r) fighter(state === "clear" ? "foe" : "me").classList.add("is-down"); }, 500); }

    if (state === "clear") record();
    const fb = el("div", `chal__fb ${ok ? "is-ok" : "is-ng"}`);
    fb.append(el("h3", "", ok ? "✓ 答對了" : "✗ 答錯了"));
    if (!ok) fb.append(compare(mine, right));
    fb.append(el("p", "", q.exp));
    if (!ok && run.hearts > 0) fb.append(el("p", "gm-note", "這題等一下會再出一次，答對才算打到對手。"));
    fb.append(sourceLine(q.src));

    // 只留題目、（一般題）你選的與正確的選項、講解
    box.querySelectorAll(".chal__opts-row, .chal__keyhint, .chal__why, .chal__opts:not(.is-done), .chal__term").forEach((x) => x.remove());
    box.append(fb);
    box.querySelector(".chal__hud").replaceWith(hud());
    $("chal-tbar").style.visibility = "hidden";
    setFoot(run.hearts > 0 && run.queue.length ? "繼續" : "看結果", advance, true);
    // 題目＋講解放得下就從題目看起，放不下就直接看講解
    const top = (n) => n.getBoundingClientRect().top - box.getBoundingClientRect().top + box.scrollTop;
    const qy = top(box.querySelector(".chal__q")), fy = top(fb);
    box.scrollTop = fy + fb.offsetHeight - qy <= box.clientHeight ? qy - 4 : fy - 8;
    live.textContent = `${ok ? "答對了" : `答錯了，正確答案：${right}`}。${q.exp}`;
  }
  function record() {
    const g = R.load(store);
    run.gold = R.isGold(run.hearts, run.practiced);
    if (R.recordStage(g, stage, run.hearts, run.practiced)) R.save(store, g);
    window.GameArt?.cleared(stage);
    window.GameArt?.refresh();
    paintStages();
  }
  function compare(mine, right) {
    const c = el("div", "chal__cmp");
    c.append(el("span", "", "你的答案"), el("code", "", mine), el("span", "", "正確答案"), el("code", "", right));
    return c;
  }
  function advance() {
    const state = Q.status(run);
    if (state !== "play") return result(state === "clear");
    Q.next(run); ask();
  }
  function result(clear) {
    clearInterval(tick);
    const info = stageInfo(stage), res = el("div", "chal__res"), gold = !!run.gold;
    const icon = el("div", "chal__res-icon", clear ? "🎉" : "💪");
    icon.setAttribute("aria-hidden", "true");
    res.append(icon, el("h2", "", clear ? `打倒${info.foe}，過關！` : "愛心用完了"));
    if (clear) {
      if (!window.GameArt?.has()) res.append(el("p", "gm-note", "過關紀錄已存下。"));
      else res.append(el("p", "gm-note", `道場牆上掛上一塊${gold ? "金邊" : ""}名札${gold ? "（3 顆愛心都在）" : ""}${stage === "boss" ? "，並擺上大太鼓" : ""}。`));
    } else res.append(el("p", "gm-note", "不鎖關、不用等，馬上可以重打。"));
    const stats = el("div", "chal__stats"); // 過關或失敗都顯示（GAMIFICATION_PLAN 5.1）
    for (const t of [`分數 ${run.score}`, `用時 ${Math.round((Date.now() - run.t0) / 1000)} 秒`, `最高連擊 ${run.max}`, `愛心剩 ${run.hearts}`]) stats.append(el("span", "", t));
    icon.nextElementSibling.after(stats);
    const rev = el("div", "chal__rev");
    rev.append(el("h3", "", run.wrong.length ? "錯題複習" : "全部答對，沒有錯題要複習。"));
    for (const w of run.wrong) {
      const item = el("div", "chal__rev-item");
      item.append(el("b", "", w.q), compare(w.mine, w.right), el("p", "", w.exp), sourceLine(w.src));
      rev.append(item);
    }
    res.append(rev);
    box.textContent = "";
    box.append(res);
    box.scrollTop = 0;
    live.textContent = clear ? "過關！" : "愛心用完了";
    setFoot(clear ? "再打一次" : "立刻重打", start, false);
  }

  // ---------- 鍵盤 ----------
  const typing = (t) => !!t && (t.isContentEditable || /^(TEXTAREA|SELECT)$/.test(t.tagName) || (t.tagName === "INPUT" && !/^(checkbox|radio|button|range)$/.test(t.type)));
  const blocked = () => root.inert || !!document.querySelector("dialog[open]");
  // 選項快捷鍵看「實體按鍵位置」（e.code）：注音把 1 變成ㄅ、全形變成１，e.code 一律是 Digit1
  document.addEventListener("keydown", (e) => {
    if (!(e.code in KEYMAP) || blocked()) return;
    if (e.isComposing || e.repeat || e.metaKey || e.ctrlKey || e.altKey || typing(e.target)) return;
    const b = box.querySelectorAll(".chal__opts:not(.is-done) .chal__opt:not(:disabled)")[KEYMAP[e.code]];
    if (!b) return;
    e.preventDefault(); b.click();
  });
  // 「繼續」＝任意鍵；結果畫面與開始畫面只認 Enter 或點擊
  document.addEventListener("keydown", (e) => {
    // 按住 Enter／空白不放時，不讓焦點上的選項被連續點下去
    if (e.repeat && (e.key === "Enter" || e.key === " ") && e.target?.closest?.(".chal__opt")) return e.preventDefault();
    if (foot.hidden || blocked()) return;
    const t = e.target, press = e.key === "Enter" || e.key === " ";
    if (t === go) { // 焦點在按鈕上：交給按鈕本身，只擋掉按住不放與剛出現時的連按
      if (press && (e.repeat || Date.now() - footAt < 500 || (!anyAt && e.key === " "))) e.preventDefault();
      if (press) return;
    }
    if (!anyAt || e.isComposing || e.repeat || e.metaKey || e.ctrlKey || e.altKey || ANY_SKIP.test(e.key) || typing(t)) return;
    if (press && t?.closest?.("a, button, input, summary")) return; // 焦點在連結或其他按鈕上：照原本的作用
    if (Date.now() - anyAt < 500) return;
    e.preventDefault(); go.click();
  });

  // ---------- 開始 ----------
  const getJSON = async (p) => { try { const r = await fetch(p, { cache: "no-store" }); return r.ok ? await r.json() : null; } catch { return null; } };
  document.addEventListener("DOMContentLoaded", async () => {
    const names = [...Object.values(Q.BANKS), "boss"];
    const [mon, ...files] = await Promise.all([getJSON("assets/game/monsters.json"), ...names.map((n) => getJSON(`assets/quiz/${n}.json`))]);
    monsters = mon;
    names.forEach((n, i) => { bank[n] = files[i]; });
    pick(R.STAGES.find((id) => !R.load(store).stages[id]) || "boss"); // 從第一個還沒過的關開始
    document.addEventListener("gm-paint", () => { paintStages(); drawArena(); }); // 重置進度後 ★ 要一起清掉
    window.addEventListener("resize", drawArena);
    setInterval(() => { if (reduce.matches) return; frame = (frame + 1) % 4; drawMe(); }, 450);
  });
})();
