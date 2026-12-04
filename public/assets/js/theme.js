// 淺色／深色模式：放在 <head> 不加 defer，畫面出現前就套好，避免一閃白底。
// 沒選過就跟著電腦的深淺色設定（而且會跟著變）；按過導覽列的切換鈕就記住選擇（存在這台電腦的瀏覽器）。
(() => {
  const KEY = "lp-theme";
  const media = window.matchMedia("(prefers-color-scheme: dark)");
  let pageChoice = null; // 瀏覽器存不了設定（例如無痕模式）時，至少這一頁照按鈕切換
  const saved = () => {
    try { return localStorage.getItem(KEY) || pageChoice; } catch { return pageChoice; }
  };
  const current = () => saved() || (media.matches ? "dark" : "light");
  const apply = () => {
    const t = current();
    document.documentElement.dataset.theme = t;
    const btn = document.getElementById("btn-theme");
    if (btn) {
      btn.textContent = t === "dark" ? "淺色模式" : "深色模式";
      btn.setAttribute("aria-label", t === "dark" ? "切換成淺色模式" : "切換成深色模式");
    }
  };
  apply();
  media.addEventListener("change", () => { if (!saved()) apply(); });

  document.addEventListener("DOMContentLoaded", () => {
    const nav = document.querySelector(".nav__inner");
    if (!nav) return;
    const btn = document.createElement("button");
    btn.type = "button";
    btn.id = "btn-theme";
    btn.className = "nav__btn nav__theme";
    btn.addEventListener("click", () => {
      pageChoice = current() === "dark" ? "light" : "dark";
      try { localStorage.setItem(KEY, pageChoice); } catch { /* 存不了就只切這一頁 */ }
      apply();
    });
    nav.appendChild(btn);
    apply();
  });
})();
