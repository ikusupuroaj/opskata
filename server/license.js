// 授權檢查接點（2026-12-03 使用者決定：先做成開源；將來可能要匯入授權檔案，服務才能啟動）。
//
// 現在：開源版，一律放行，不讀任何檔案。
// 將來要加授權時，只改這個檔案：
//   1. 授權檔放在 config/license.json（不進 git，和 config.env 一樣由管理員放到主機上）。
//   2. 在這裡讀檔、驗簽章（用公開金鑰驗，私鑰只在發授權的人手上），回傳 { ok:false, reason } 時後端不啟動。
//   3. 授權內容可以帶「開放哪些題目包」，由 app.js 的 loadLab 依此過濾。
// 注意：程式開源時，任何人都能把這段檢查拿掉。所以授權真正能保護的是「不開源的題目包」
// （例如付費題庫以簽章或加密發行），不是後端程式本身。
export const EDITION = "open-source";

/** @returns {Promise<{ok:true, edition:string} | {ok:false, reason:string}>} */
export async function checkLicense() {
  return { ok: true, edition: EDITION };
}
