// 角色成長規則（沒有畫面，game.js 用；test/game.test.js 直接測）。
// 成長紀錄獨立存在 lp.game.v1，只加不減：取消「讀完了」、清掉練習紀錄、伺服器只留最近 3 場模擬考試成績，都不會讓腰帶倒退。
// 只有「重置成長進度」會歸零：之後只算重置以後才完成的筆記、練習題與模擬考試。
"use strict";

window.GameRules = (() => {
  const KEY = "lp.game.v1";
  // 修煉值＝讀完的筆記 ×1 ＋ 通過的練習題 ×2（2026-12-12 使用者定）
  const BELTS = [
    { name: "白帶", color: "#F4F2EC", need: 0 },
    { name: "黃帶", color: "#E8C33A", need: 15 },
    { name: "綠帶", color: "#3E9B4F", need: 35 },
    { name: "藍帶", color: "#2F5FB3", need: 60 },
    { name: "茶帶", color: "#7A4A2A", need: 90 }, // 另外要考過 1 次模擬考試（正式版）
    { name: "黑帶", color: "#1C1C1C", need: 90 }, // 茶帶＋模擬考試及格 1 次
  ];
  const FULL_PASSES = 2; // 全破：筆記全讀、練習題全過、模擬考試及格 2 次、闖關全過 → 金色光環、「全破」稱號、金匾額
  // 全破造型：黑帶就解鎖（2026-12-13 使用者定，讓玩家早點拿到；真正全破改給金色獎勵，不再換造型）

  // 闖關：5 領域各 2 關＋混合魔王關
  const STAGES = [...["ops", "net", "sto", "usr", "eng"].flatMap((k) => [`${k}-1`, `${k}-2`]), "boss"];

  const CHARS = ["a3", "b2", "b4", "c2"]; // 可選角色
  // 重置時間不可能在未來：電腦時間調錯或檔案亂寫時壓回現在，否則之後的進度永遠不計
  const resetTime = (x) => (Number.isFinite(x) && x > 0 ? Math.min(x, Date.now()) : 0);

  const empty = () => ({ v: 1, notes: {}, labs: {}, exams: {}, stages: {}, daily: {}, bestWeeks: 0, resetAt: 0, char: null, hidden: false, seenBelt: -1 });
  const isObj = (x) => x && typeof x === "object" && !Array.isArray(x);

  function load(store) {
    try {
      const v = JSON.parse(store.getItem(KEY) || "null");
      if (isObj(v) && v.v === 1) {
        const g = { ...empty(), ...v };
        for (const k of ["notes", "labs", "exams", "stages"]) if (!isObj(g[k])) g[k] = {};
        // 闖關紀錄只收認得的關卡與正確格式
        g.stages = Object.fromEntries(STAGES.filter((id) => isObj(g.stages[id]) && Number.isFinite(g.stages[id].at))
          .map((id) => [id, { at: g.stages[id].at, gold: g.stages[id].gold === true }]));
        g.daily = cleanDaily(g.daily);
        g.bestWeeks = weekCount(g.bestWeeks);
        g.resetAt = resetTime(g.resetAt);
        if (!CHARS.includes(g.char)) g.char = null;
        return g;
      }
    } catch { /* 壞掉的紀錄當成沒有 */ }
    return empty();
  }
  function save(store, g) {
    try { store.setItem(KEY, JSON.stringify(g)); return true; } catch { return false; }
  }

  /**
   * 把現有紀錄裡「第一次達成」的項目加進成長紀錄（只加不減）。
   * src.checks：lp.check.v1（{ 筆記代號: ISO 時間 }）；src.noteIds：已寫好的筆記代號
   * src.progress：lp.progress.v1；src.labIds：算分的練習題代號（LFCS、不含暖身題）。沒給就不更新練習題。
   * src.history：GET api/exam 的 history（只看正式版）
   */
  function merge(g, src, now = Date.now()) {
    const ok = (ts) => Number.isFinite(ts) && ts >= g.resetAt;
    for (const [id, at] of Object.entries(src.checks || {})) {
      if (g.notes[id] || (src.noteIds && !src.noteIds.has(id))) continue;
      const ts = Date.parse(at);
      if (ok(ts)) g.notes[id] = ts;
      else if (!Number.isFinite(ts) && !g.resetAt) g.notes[id] = now;
    }
    if (src.labIds) {
      for (const [id, p] of Object.entries(src.progress || {})) {
        if (g.labs[id] || !src.labIds.has(id) || !isObj(p)) continue;
        const full = p.best && p.best.total > 0 && p.best.passed === p.best.total;
        if (!full) continue;
        // 重置前就過關的題目，這裡看不出重置後有沒有再過（best 不會退步）：交給 recordPass 在驗證通過當下記
        if (ok(p.doneAt)) g.labs[id] = p.doneAt;
      }
    }
    for (const h of src.history || []) {
      if (!isObj(h) || h.kind !== "full" || !isObj(h.summary)) continue;
      const k = String(h.startedAt);
      if (g.exams[k] || !ok(h.at)) continue;
      g.exams[k] = { at: h.at, percent: Number(h.summary.percent) || 0, pass: !!h.summary.pass };
    }
    return g;
  }

  /** totals：{ notes: 筆記總數, labs: 練習題總數, challenge: 闖關是否全過（challengeDone） } */
  function summary(g, totals = {}) {
    const notes = Object.keys(g.notes).length;
    const labs = Object.keys(g.labs).length;
    const exams = Object.values(g.exams);
    const taken = exams.length;
    const passes = exams.filter((e) => e.pass).length;
    const points = notes + labs * 2;
    const max = (totals.notes || 0) + (totals.labs || 0) * 2;
    let belt = 0;
    for (let i = 1; i <= 4; i++) if (points >= BELTS[i].need) belt = i;
    if (belt === 4 && taken < 1) belt = 3;
    if (belt === 4 && passes >= 1) belt = 5;
    const full = !!totals.notes && notes >= totals.notes && labs >= totals.labs && passes >= FULL_PASSES && !!totals.challenge;
    return { notes, labs, taken, passes, points, max, belt, full, costume: belt === 5 };
  }

  /** 離下一條腰帶還差什麼（給面板的一句話） */
  function nextStep(s) {
    if (s.full) return "已全破：金色光環與「全破」稱號已獲得";
    if (s.belt === 5) return "黑帶，全破造型已解鎖。再達成全破（筆記全讀、練習題全過、模擬考試及格 2 次、闖關全過）可得金色光環與「全破」稱號";
    if (s.belt === 4) return "模擬考試（正式版）及格 1 次就升黑帶，同時解鎖全破造型";
    if (s.belt === 3 && s.points >= BELTS[4].need) return "修煉值已夠，考 1 次模擬考試（正式版）就升茶帶";
    const n = BELTS[s.belt + 1];
    return `距離${n.name}還差 ${n.need - s.points} 點`;
  }

  /** 各領域能力評價 0～100：該領域筆記讀完比例 ×40 ＋ 練習題通過比例 ×60。meta：[{ name, notes: [代號], labs: [代號] }] */
  function domains(g, meta) {
    return meta.map((d) => {
      const n = d.notes.length ? d.notes.filter((id) => g.notes[id]).length / d.notes.length : 0;
      const l = d.labs.length ? d.labs.filter((id) => g.labs[id]).length / d.labs.length : 0;
      return { name: d.name, score: Math.round(n * 40 + l * 60), labRatio: l, labsDone: d.labs.filter((id) => g.labs[id]).length, labsTotal: d.labs.length };
    });
  }

  /** 裝備等級：該領域練習題通過 30% 木、60% 鐵、90% 金 */
  const gear = (ratio) => (ratio >= 0.9 ? "金" : ratio >= 0.6 ? "鐵" : ratio >= 0.3 ? "木" : null);

  /** 練習題驗證全過的當下記一筆（game.js 包住 LabProgress.record 呼叫）。labIds：算分的題目 */
  function recordPass(g, id, data, labIds, now = Date.now()) {
    const total = Number(data && data.total) || 0;
    if (!total || Number(data.passed) !== total || g.labs[id] || (labIds && !labIds.has(id))) return false;
    g.labs[id] = now;
    return true;
  }

  /** 這次過關能不能鑲金邊：3 顆愛心都在，而且有計時（放寬時間也算；練習模式不算。2026-12-22 使用者定） */
  const isGold = (hearts, practice) => hearts >= 3 && !practice;
  /** 過關記一筆（只加不減）：金邊拿到過就保留 */
  function recordStage(g, id, hearts, practice = false, now = Date.now()) {
    if (!STAGES.includes(id) || !(hearts > 0)) return false;
    const old = g.stages[id], gold = isGold(hearts, practice) || !!old?.gold;
    if (old && old.gold === gold) return false;
    g.stages[id] = { at: old ? old.at : now, gold };
    return true;
  }
  const challengeDone = (g) => STAGES.every((id) => !!g.stages[id]);
  /** 某領域（ops、net…）的裝備有幾顆 ★：兩關都過 1 顆，兩關都是金邊 2 顆 */
  const domainStars = (g, key) => { const two = [g.stages[`${key}-1`], g.stages[`${key}-2`]]; return two.every((x) => x?.gold) ? 2 : two.every(Boolean) ? 1 : 0; };

  /** 準備度：練習題過半可以考模擬考試；最近 2 場正式版都及格可以考正式考試 */
  function readiness(g, s, totals) {
    const recent = Object.values(g.exams).sort((a, b) => b.at - a.at).slice(0, 2);
    return {
      mock: totals.labs ? s.labs >= Math.ceil(totals.labs / 2) : false,
      real: recent.length === 2 && recent.every((e) => e.pass),
    };
  }

  /** 重置成長進度：腰帶與紀錄歸零，角色選擇與隱藏設定保留 */
  function reset(g, now = Date.now()) {
    return { ...empty(), resetAt: now, char: g.char, hidden: g.hidden, seenBelt: 0 };
  }

  // ---------- 每日任務與週連續（2026-12-22 使用者定：任務不給修煉值，只蓋印記） ----------
  // g.daily：{ "2026-12-22": { tasks: ["note:net", …], done: { "note:net": 完成時間 } } }，日期用電腦的本地時間
  const AREAS = { ops: "維運部署", net: "網路", sto: "儲存", usr: "使用者與群組", eng: "基本指令", bas: "基礎篇" };
  const AREA5 = ["ops", "net", "sto", "usr", "eng"];
  const TASK = /^(note:(ops|net|sto|usr|eng|bas)|(lab|stage):(ops|net|sto|usr|eng))$/;
  const FILLS = 2; // 每月補簽次數（自動使用；漏掉的週算在它週一所在的月份）
  const areaOf = (name) => Object.keys(AREAS).find((k) => AREAS[k] === name);

  const pad = (n) => String(n).padStart(2, "0");
  const dayKey = (now = Date.now()) => { const d = new Date(now); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
  /** 日期字串 → 第幾天（純日曆計算，不受時區與日光節約影響）；不是真的日期回 NaN */
  const dayNo = (key) => {
    const t = /^\d{4}-\d{2}-\d{2}$/.test(key) ? Date.parse(`${key}T00:00:00Z`) : NaN;
    return Number.isFinite(t) && new Date(t).toISOString().slice(0, 10) === key ? t / 864e5 : NaN;
  };
  const weekOf = (n) => Math.floor((n + 3) / 7); // 週一開始（1970-01-01 是週四）
  const monday = (w) => new Date((w * 7 - 3) * 864e5);

  function cleanDaily(v) {
    const out = {};
    for (const [day, d] of Object.entries(isObj(v) ? v : {})) {
      if (!Number.isFinite(dayNo(day)) || !isObj(d)) continue;
      out[day] = {
        tasks: [...new Set(Array.isArray(d.tasks) ? d.tasks : [])].filter((t) => typeof t === "string" && TASK.test(t)).slice(0, 3),
        done: Object.fromEntries(Object.entries(isObj(d.done) ? d.done : {}).filter(([t, at]) => TASK.test(t) && Number.isFinite(at))),
      };
    }
    return out;
  }
  const weekCount = (x) => (Number.isInteger(x) && x > 0 && x < 5200 ? x : 0);
  const doneCount = (d) => Object.keys(d.done).length;

  /** 某一天的 3 個任務：只看日期與「哪些領域還有沒讀的筆記」（全讀完就改成多過 1 題練習題） */
  function dailyTasks(day, noteAreas) {
    const n = dayNo(day), at = (list, i) => list[((i % list.length) + list.length) % list.length];
    return [noteAreas.length ? `note:${at(noteAreas, n)}` : `lab:${at(AREA5, n + 1)}`, `lab:${at(AREA5, n + 2)}`, `stage:${at(AREA5, n + 4)}`];
  }
  /** 今天的任務：第一次看到時定下來，當天不再變。ctx：{ noteDomain, labDomain }（代號 → 領域名稱） */
  function ensureDaily(g, ctx, now = Date.now()) {
    const day = dayKey(now), cur = g.daily[day];
    if (cur && cur.tasks.length === 3) return cur;
    const noteAreas = Object.keys(AREAS).filter((k) => Object.entries(ctx.noteDomain).some(([id, name]) => name === AREAS[k] && !g.notes[id]));
    // 沒完成任何任務的舊日子不留，紀錄才不會一直變大
    for (const k of Object.keys(g.daily)) if (k !== day && !doneCount(g.daily[k])) delete g.daily[k];
    return (g.daily[day] = { tasks: dailyTasks(day, noteAreas), done: cur ? cur.done : {} });
  }
  /**
   * 完成一件事時對照今天的任務，有達成就蓋印記並回傳任務代號，沒有回 null。
   * kind：note（勾「讀完了」；以前就讀過的不算）、lab（驗證全過；重練也算）、stage（過關；重打也算）。
   * 要在 merge／recordPass 之前呼叫，才分得出筆記是不是第一次讀完。
   */
  function recordDaily(g, kind, id, ctx, now = Date.now()) {
    if (kind === "note" && g.notes[id]) return null;
    const area = kind === "stage" ? id.split("-")[0] : areaOf((kind === "note" ? ctx.noteDomain : ctx.labDomain)[id]);
    const today = ensureDaily(g, ctx, now), t = `${kind}:${area}`;
    if (!today.tasks.includes(t) || today.done[t]) return null;
    today.done[t] = now;
    return t;
  }
  function taskText(t) {
    const [kind, area] = t.split(":");
    return kind === "note" ? `讀完 1 份「${AREAS[area]}」筆記` : kind === "lab" ? `通過 1 題「${AREAS[area]}」練習題` : `闖過 1 關「${AREAS[area]}」`;
  }

  /**
   * 週連續：當週完成任 1 個每日任務就算有練。由 g.daily 算出來；最佳紀錄另存 g.bestWeeks（合併進舊日子會改變補簽的分配，最佳紀錄不能因此下降）。
   * 漏掉的週自動用補簽接上（每月 2 次；接上但不加週數）；整段補得起來才用，補不起來就重新開始算，最佳紀錄保留。
   */
  function streak(g, now = Date.now()) {
    const today = dayNo(dayKey(now)), cur = weekOf(today), used = {}, filled = new Set();
    const weeks = [...new Set(Object.entries(g.daily).filter(([k, d]) => dayNo(k) <= today && doneCount(d)).map(([k]) => weekOf(dayNo(k))))].sort((a, b) => a - b);
    const month = (w) => monday(w).toISOString().slice(0, 7);
    const fill = (from, to) => { // 補上 from、to 之間（不含兩端）漏掉的週
      if (to - from > FILLS * 3) return false; // 最多跨 2 個月，差這麼多一定補不起來
      const add = {};
      for (let w = from + 1; w < to; w++) add[month(w)] = (add[month(w)] || 0) + 1;
      if (Object.entries(add).some(([m, n]) => (used[m] || 0) + n > FILLS)) return false;
      for (const [m, n] of Object.entries(add)) used[m] = (used[m] || 0) + n;
      for (let w = from + 1; w < to; w++) filled.add(w);
      return true;
    };
    let run = 0, best = g.bestWeeks;
    weeks.forEach((w, i) => { run = i && fill(weeks[i - 1], w) ? run + 1 : 1; best = Math.max(best, run); });
    const thisWeek = weeks.includes(cur);
    if (weeks.length && !thisWeek && !fill(weeks[weeks.length - 1], cur)) run = 0;
    const marks = Array.from({ length: 8 }, (_, i) => {
      const w = cur - 7 + i, d = monday(w);
      return { label: `${d.getUTCMonth() + 1}/${d.getUTCDate()}`, state: weeks.includes(w) ? "done" : filled.has(w) ? "fill" : w === cur ? "now" : "none" };
    });
    return { weeks: run, best, thisWeek, left: FILLS - (used[month(cur)] || 0), marks };
  }

  // ---------- 匯出／匯入（2026-12-22 使用者定：含成長、筆記已讀、練習紀錄；匯入是合併，取較好的） ----------
  const CHECK_KEY = "lp.check.v1", PROGRESS_KEY = "lp.progress.v1";
  const ID = /^[A-Za-z0-9][\w.-]{0,63}$/; // 筆記、題目、考試紀錄的代號
  const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
  const readObj = (store, k) => { try { const v = JSON.parse(store.getItem(k) || "{}"); return isObj(v) ? v : {}; } catch { return {}; } };

  function exportData(store, now = Date.now()) {
    const { labDomain, ...game } = load(store); // labDomain 是題目清單的快取，匯入後會自己重抓
    return { app: "opskata", kind: "progress", v: 1, exportedAt: new Date(now).toISOString(), game, checks: readObj(store, CHECK_KEY), progress: readObj(store, PROGRESS_KEY) };
  }

  /** 檢查匯入的檔案。整份不對回 { error }；個別幾筆壞掉就略過並計數（skipped），不碰瀏覽器裡的紀錄 */
  function parseBackup(text) {
    let v;
    try { v = JSON.parse(String(text).replace(/^\uFEFF/, "")); } catch { return { error: "這個檔案讀不懂，可能不是進度檔，或檔案不完整。" }; }
    if (!isObj(v) || v.app !== "opskata" || v.kind !== "progress") return { error: "這不是 opskata 的進度檔。" };
    if (Number.isFinite(v.v) && v.v > 1) return { error: "這個進度檔是較新版本的網站匯出的，請先更新網站再匯入。" };
    if (v.v !== 1 || !isObj(v.game) || v.game.v !== 1 || !isObj(v.checks) || !isObj(v.progress)) return { error: "進度檔的內容不完整，沒有匯入。" };
    let skipped = 0;
    const pick = (src, fix) => {
      const out = {};
      if (src !== undefined && !isObj(src)) skipped++;
      for (const [id, x] of Object.entries(isObj(src) ? src : {})) {
        const y = ID.test(id) ? fix(x, id) : undefined;
        if (y === undefined) skipped++; else out[id] = y;
      }
      return out;
    };
    const time = (x) => (Number.isFinite(x) && x > 0 ? x : undefined);
    const count = (x) => (Number.isInteger(x) && x >= 0 ? x : 0);
    const s = v.game;
    const game = {
      ...empty(),
      notes: pick(s.notes, time), labs: pick(s.labs, time),
      exams: pick(s.exams, (e) => (isObj(e) && time(e.at) ? { at: e.at, percent: Number.isFinite(e.percent) ? e.percent : 0, pass: e.pass === true } : undefined)),
      stages: pick(s.stages, (x, id) => (STAGES.includes(id) && isObj(x) && time(x.at) ? { at: x.at, gold: x.gold === true } : undefined)),
      daily: cleanDaily(s.daily),
      bestWeeks: weekCount(s.bestWeeks),
      resetAt: resetTime(s.resetAt),
      char: CHARS.includes(s.char) ? s.char : null,
      hidden: s.hidden === true,
      seenBelt: Number.isInteger(s.seenBelt) && s.seenBelt >= -1 && s.seenBelt < BELTS.length ? s.seenBelt : -1,
    };
    skipped += Object.keys(isObj(s.daily) ? s.daily : {}).length - Object.keys(game.daily).length;
    const checks = pick(v.checks, (at) => (typeof at === "string" && Number.isFinite(Date.parse(at)) ? new Date(at).toISOString() : undefined));
    const progress = pick(v.progress, (p) => {
      if (!isObj(p)) return undefined;
      const b = p.best, good = isObj(b) && Number.isInteger(b.passed) && Number.isInteger(b.total) && b.total > 0 && b.passed >= 0 && b.passed <= b.total;
      if (b && !good) return undefined;
      return { attempts: count(p.attempts), best: good ? { passed: b.passed, total: b.total } : null, lastAt: time(p.lastAt) || null, doneAt: (good && b.passed === b.total && time(p.doneAt)) || null };
    });
    return { data: { exportedAt: Number.isFinite(Date.parse(v.exportedAt)) ? Date.parse(v.exportedAt) : null, game, checks, progress }, skipped };
  }

  const union = (a, b, both) => { const out = { ...a }; for (const k of Object.keys(b)) out[k] = has(a, k) ? both(a[k], b[k]) : b[k]; return out; };
  const doneDays = (g) => Object.values(g.daily).filter(doneCount).length;

  /** 合併兩份成長紀錄：完成的項目都留，同一項取較早完成、較好的成績 */
  function mergeGame(a, b) {
    // 這個瀏覽器還沒有自己的進度（例如剛清掉資料）：角色與隱藏設定也用檔案裡的
    const fresh = ![a.notes, a.labs, a.stages].some((x) => Object.keys(x).length) && !doneDays(a);
    // 這時本機只可能有伺服器帶回來的模擬考試：檔案重置以前考的不能跟著復活
    if (fresh) a = { ...a, exams: Object.fromEntries(Object.entries(a.exams).filter(([, e]) => e.at >= b.resetAt)) };
    return {
      ...a,
      notes: union(a.notes, b.notes, Math.min), labs: union(a.labs, b.labs, Math.min),
      exams: union(a.exams, b.exams, (x, y) => ((y.pass && !x.pass) || (y.pass === x.pass && y.percent > x.percent) ? y : x)),
      stages: union(a.stages, b.stages, (x, y) => ({ at: Math.min(x.at, y.at), gold: x.gold || y.gold })),
      daily: union(a.daily, b.daily, (x, y) => ({ tasks: (doneCount(y) > doneCount(x) ? y : x).tasks, done: union(x.done, y.done, Math.min) })),
      bestWeeks: Math.max(a.bestWeeks, b.bestWeeks), resetAt: Math.max(a.resetAt, b.resetAt),
      seenBelt: Math.max(a.seenBelt, b.seenBelt),
      char: (fresh && b.char) || a.char, hidden: fresh ? b.hidden : a.hidden,
    };
  }
  function mergeProgress(a, b) {
    return union(a, b, (x, y) => {
      if (!isObj(x)) return y;
      const rate = (p) => (p.best && p.best.total > 0 ? p.best.passed / p.best.total : -1);
      const done = [x.doneAt, y.doneAt].filter(Boolean);
      return {
        ...x,
        attempts: Math.max(Number(x.attempts) || 0, y.attempts), best: rate(y) > rate(x) ? y.best : x.best || null,
        lastAt: Math.max(x.lastAt || 0, y.lastAt || 0) || null, doneAt: done.length ? Math.min(...done) : null,
      };
    });
  }
  /** 把 parseBackup 的 data 併進瀏覽器。三份紀錄要嘛全寫成功，要嘛全部還原；回傳是否成功 */
  function applyBackup(store, data) {
    const keys = [KEY, CHECK_KEY, PROGRESS_KEY];
    let old;
    try {
      old = keys.map((k) => store.getItem(k));
      const next = [mergeGame(load(store), data.game), union(readObj(store, CHECK_KEY), data.checks, (x) => x), mergeProgress(readObj(store, PROGRESS_KEY), data.progress)];
      keys.forEach((k, i) => store.setItem(k, JSON.stringify(next[i])));
      return true;
    } catch {
      if (old) {
        // 先全部移除再寫回，避免空間不足時寫不回去
        for (const k of keys) try { store.removeItem(k); } catch { /* 繼續還原下一個 */ }
        keys.forEach((k, i) => { if (old[i] !== null) try { store.setItem(k, old[i]); } catch { /* 繼續還原下一個 */ } });
      }
      return false;
    }
  }

  return { dayKey, dailyTasks, ensureDaily, recordDaily, taskText, streak, exportData, parseBackup, applyBackup, doneDays, CHARS, KEY, BELTS, FULL_PASSES, STAGES, recordStage, isGold, challengeDone, domainStars, load, save, merge, recordPass, summary, nextStep, domains, gear, readiness, reset };
})();
