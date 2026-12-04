// 測試共用：等條件成立（取代固定 sleep，慢機器也穩定）
export async function waitFor(fn, { timeoutMs = 3000, stepMs = 10, msg = "條件沒有在時限內成立" } = {}) {
  const end = Date.now() + timeoutMs;
  for (;;) {
    if (await fn()) return;
    if (Date.now() > end) throw new Error(msg);
    await new Promise((r) => setTimeout(r, stepMs));
  }
}
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const session = (vms, extra = {}) => ({ vms, createdAt: Date.now(), runningSince: Date.now(), lastActivity: Date.now(), stoppedAt: null, note: null, ...extra });
