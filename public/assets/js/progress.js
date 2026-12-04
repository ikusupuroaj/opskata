// 進度紀錄：沒有登入，所以只存在這台電腦的瀏覽器（localStorage）。換電腦、換瀏覽器或清除瀏覽資料就不見了。
// 入口頁與練習頁共用。每題記：最佳成績、驗證次數、最後一次驗證時間、第一次全部通過的時間。
"use strict";

window.LabProgress = (() => {
  const KEY = "lp.progress.v1";
  // 私密視窗、封鎖網站資料時 localStorage 可能讀不到或寫不進去：一律當成沒有紀錄，不讓頁面壞掉
  function load() {
    try {
      const v = JSON.parse(localStorage.getItem(KEY) || "{}");
      return v && typeof v === "object" && !Array.isArray(v) ? v : {};
    } catch {
      return {};
    }
  }
  function save(all) {
    try {
      localStorage.setItem(KEY, JSON.stringify(all));
      return true;
    } catch {
      return false;
    }
  }
  return {
    all: load,
    get: (id) => load()[id] || null,
    /** 記一次驗證結果。data = { passed, total } */
    record(id, data) {
      const passed = Number(data.passed) || 0;
      const total = Number(data.total) || 0;
      if (!id || !total) return;
      const all = load();
      const p = all[id] || { attempts: 0, best: null, lastAt: null, doneAt: null };
      p.attempts += 1;
      p.lastAt = Date.now();
      if (!p.best || passed / total > p.best.passed / p.best.total) p.best = { passed, total };
      if (passed === total && !p.doneAt) p.doneAt = p.lastAt;
      all[id] = p;
      save(all);
    },
    clear() {
      try {
        localStorage.removeItem(KEY);
      } catch {
        /* 讀不到就算了 */
      }
    },
  };
})();
