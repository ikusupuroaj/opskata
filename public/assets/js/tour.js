// 新手導覽（約 1 分鐘）：第一次打開練習頁時自動出現，依序框出頁面上的 5 個地方。
// 看過就記在瀏覽器（localStorage），之後只在按「操作導覽」時出現。
"use strict";

window.LabTour = (() => {
  const KEY = "lp.tour.v1";
  const STOPS = [
    {
      sel: "#exam-task",
      title: "1／5　先看實考題型",
      text: "實考是英文題目、不給步驟。建議先只看這段，試著自己做完。",
    },
    {
      sel: ".envcard",
      title: "2／5　建立練習機",
      text: "按「建立練習環境」，後端會開一台（或幾台）真的 Linux 練習機，約 1 分鐘。閒置太久會自動關機，離開頁面會自動刪除。",
    },
    {
      sel: ".term",
      title: "3／5　在終端機打指令",
      text: "練習機好了會自動連上這裡。點一下終端機就能打字，打完按 Enter 執行；需要管理員權限就在指令前加 sudo。",
    },
    {
      sel: ".steps",
      title: "4／5　卡住再看步驟與提示",
      text: "每一步有三層提示：方向、指令、完整解答。提示看越少，越接近實考。",
    },
    {
      sel: ".verify",
      title: "5／5　做完按「驗證」",
      text: "系統會檢查每一步做對沒有，做錯會說原因，可以改了再驗。成績只存在這台電腦的瀏覽器，換電腦或清除瀏覽資料就不見了。",
    },
  ];

  let i = 0;
  let layer = null;
  let onEnd = null;

  const seen = () => {
    try {
      return localStorage.getItem(KEY) === "done";
    } catch {
      return true; // 讀不到就不要每次都跳出來
    }
  };
  const markSeen = () => {
    try {
      localStorage.setItem(KEY, "done");
    } catch {
      /* 寫不進去就算了 */
    }
  };

  function el(tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined) n.textContent = text;
    return n;
  }

  function visibleStops() {
    return STOPS.filter((s) => isVisible(document.querySelector(s.sel)));
  }

  function place() {
    if (!layer) return;
    const stops = layer.stops;
    const target = document.querySelector(stops[i].sel);
    const r = target.getBoundingClientRect();
    const pad = 6;
    Object.assign(layer.ring.style, { top: `${r.top - pad}px`, left: `${r.left - pad}px`, width: `${r.width + pad * 2}px`, height: `${r.height + pad * 2}px` });
    // 說明框放在目標下方；下方放不下就放上方；都放不下（目標很高）就貼在畫面底部
    const card = layer.card;
    const vw = document.documentElement.clientWidth;
    const vh = window.innerHeight;
    const cw = Math.min(360, vw - 32);
    card.style.width = `${cw}px`;
    const ch = card.offsetHeight;
    let top = r.bottom + pad + 12;
    if (top + ch > vh - 16) top = r.top - pad - 12 - ch;
    if (top < 16) top = vh - ch - 16;
    const left = Math.min(Math.max(16, r.left), vw - cw - 16);
    Object.assign(card.style, { top: `${top}px`, left: `${left}px` });
  }

  const isVisible = (t) => t && !t.hidden && t.offsetParent !== null;

  function show(dir = 1) {
    const stops = layer.stops;
    // 導覽進行中狀態可能改變，把某一站藏起來：跳過它
    while (!isVisible(document.querySelector(stops[i].sel))) {
      i += dir;
      if (i < 0 || i >= stops.length) return end();
    }
    const s = stops[i];
    layer.title.textContent = s.title.replace(/^\d+／\d+/, `${i + 1}／${stops.length}`);
    layer.text.textContent = s.text;
    layer.next.textContent = i === stops.length - 1 ? "開始練習" : "下一步";
    layer.prev.hidden = i === 0;
    const target = document.querySelector(s.sel);
    target.scrollIntoView({ block: "nearest", behavior: "instant" });
    place();
    layer.next.focus();
  }

  function end() {
    if (!layer) return;
    markSeen();
    window.removeEventListener("resize", place);
    window.removeEventListener("scroll", place, true);
    document.removeEventListener("keydown", onKey);
    layer.root.remove();
    layer = null;
    if (onEnd) onEnd();
  }

  function onKey(ev) {
    if (ev.key === "Escape") end();
  }

  function start(done) {
    if (layer) return;
    const stops = visibleStops();
    if (!stops.length) return;
    onEnd = done || null;
    i = 0;
    const root = el("div", "tour");
    const ring = el("div", "tour__ring");
    const card = el("div", "tour__card");
    card.setAttribute("role", "dialog");
    card.setAttribute("aria-modal", "true");
    card.setAttribute("aria-labelledby", "tour-title");
    const title = el("h2", "tour__title");
    title.id = "tour-title";
    const text = el("p", "tour__text");
    const bar = el("div", "tour__bar");
    const skip = el("button", "btn btn--ghost", "跳過導覽");
    const prev = el("button", "btn", "上一步");
    const next = el("button", "btn btn--primary", "下一步");
    for (const b of [skip, prev, next]) b.type = "button";
    const spacer = el("span", "tour__spacer");
    bar.append(skip, spacer, prev, next);
    card.append(title, text, bar);
    root.append(ring, card);
    document.body.append(root);
    layer = { root, ring, card, title, text, prev, next, stops };
    skip.addEventListener("click", end);
    prev.addEventListener("click", () => {
      i = Math.max(0, i - 1);
      show(-1);
    });
    next.addEventListener("click", () => {
      if (i >= stops.length - 1) return end();
      i += 1;
      show();
    });
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    document.addEventListener("keydown", onKey);
    show();
  }

  return { start, seen };
})();
