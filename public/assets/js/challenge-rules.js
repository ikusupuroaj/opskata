// 闖關挑戰規則（沒有畫面，challenge.js 用；test/challenge.test.js 直接測）。
// 一關 3 顆愛心；不用連續答對，每一題都答對一次就打倒怪物；答錯的題排到本關最後再出一次。
"use strict";

window.ChallengeRules = (() => {
  const HEARTS = 3;
  const SECONDS = { normal: 20, chain: 12 }; // 連續指令題是「每一段」的秒數
  const RELAX = 1.5;
  const BANKS = { ops: "O", net: "N", sto: "S", usr: "U", eng: "E" }; // 關卡代號前半 → 題庫檔名
  const SRC_RE = /^(?:([A-Z]\d)#([a-z]+)|lab:([a-z0-9-]{1,40}))$/;

  const isStr = (x) => typeof x === "string" && x.length > 0;
  const isChoice = (x) => !!x && Array.isArray(x.opts) && x.opts.length >= 3 && x.opts.length <= 4 && x.opts.every(isStr) && Number.isInteger(x.a) && x.a >= 0 && x.a < x.opts.length;

  /** 題目格式對不對（壞掉的題目不出） */
  function valid(q) {
    if (!q || !isStr(q.id) || !isStr(q.q) || !isStr(q.exp) || !SRC_RE.test(q.src)) return false;
    if (!q.chain) return isChoice(q);
    return isStr(q.fullCmd) && Array.isArray(q.steps) && q.steps.length >= 3 && q.steps.every((s) => isChoice(s) && isStr(s.why));
  }

  /** 出處：{ note, anchor } 或 { lab }；看不懂回 null */
  function source(src) {
    const m = SRC_RE.exec(src);
    if (!m) return null;
    return m[3] ? { lab: m[3] } : { note: m[1], anchor: m[2] };
  }

  /** 某一關的題目。bank：{ O: [...], N, S, U, E, boss: [id] } */
  function stageQuestions(bank, stageId) {
    const all = Object.values(BANKS).flatMap((k) => (Array.isArray(bank[k]) ? bank[k] : [])).filter(valid);
    if (stageId === "boss") {
      const byId = new Map(all.map((q) => [q.id, q]));
      return (Array.isArray(bank.boss) ? bank.boss : []).map((id) => byId.get(id)).filter(Boolean);
    }
    const [key, level] = String(stageId).split("-");
    if (!BANKS[key]) return [];
    return (Array.isArray(bank[BANKS[key]]) ? bank[BANKS[key]] : []).filter((q) => valid(q) && q.level === Number(level))
      .sort((a, b) => !!a.chain - !!b.chain); // 連續指令題放最後
  }

  /** 連續指令各段之間的字串（" "、" && "…），長度＝段數＋1；用來把選的指令接成和實跑一樣的一行 */
  function joiners(q) {
    let pos = 0;
    const out = q.steps.map((s, i) => {
      const piece = s.opts[s.a], at = q.fullCmd.indexOf(piece, pos);
      if (at < 0) return i ? " " : "";
      const gap = q.fullCmd.slice(pos, at);
      pos = at + piece.length;
      return gap;
    });
    out.push(q.fullCmd.slice(pos));
    return out;
  }

  const limit = (q, relax) => (q.chain ? SECONDS.chain : SECONDS.normal) * (relax ? RELAX : 1);

  /** 開一局。total＝題數＝對手體力 */
  function create(total) {
    const queue = [...Array(total).keys()];
    return { total, i: queue.shift(), queue, hp: total, hearts: HEARTS, done: new Set(), retry: new Set(), combo: 0, max: 0, score: 0 };
  }
  const loseHeart = (s) => { s.hearts = Math.max(0, s.hearts - 1); };

  /** 一題答完（愛心已在答錯當下用 loseHeart 扣掉）。used／limit：花的秒數與時限；practice：不計時、沒有快答加分 */
  function resolve(s, ok, { used = 0, limit: max = SECONDS.normal, practice = false } = {}) {
    if (ok) {
      s.combo++;
      s.max = Math.max(s.max, s.combo);
      s.score += 100 + s.combo * 10 + (practice ? 0 : Math.max(0, Math.round(50 * (1 - used / max))));
      s.hp--;
      s.done.add(s.i);
    } else {
      s.combo = Math.floor(s.combo / 2);
      s.retry.add(s.i);
      if (s.hearts > 0) s.queue.push(s.i);
    }
  }

  /** "play"＝還有下一題、"clear"＝過關、"fail"＝愛心用完 */
  const status = (s) => (s.hearts <= 0 ? "fail" : s.hp <= 0 ? "clear" : "play");
  const next = (s) => { s.i = s.queue.shift(); };

  return { HEARTS, BANKS, valid, source, stageQuestions, joiners, limit, create, loseHeart, resolve, status, next };
})();
