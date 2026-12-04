// 測試用的假環境驅動：VM 只存在記憶體裡，可以指定哪個動作要失敗。
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";

export function makeFakeDriver(init = []) {
  const vms = new Map(init.map((v) => [v.name, v.state || "Running"]));
  const calls = [];
  const d = {
    vms,
    calls,
    fail: {}, // 例如 { remove: true } → remove 會丟錯
    memMb: 16000,
    verifyStdout: "PASS s1 ok\n",
    listDelayMs: 0,
    shellMode: "ok", // ok | error
    shells: 0,
    killed: 0,
    resizes: [], // resizeShell 收到的 [cols, rows]
    typed: "", // 終端機收到的鍵盤輸入
    memDelayMs: 0,
    async listLabVms() {
      calls.push("list");
      if (d.listDelayMs) await new Promise((r) => setTimeout(r, d.listDelayMs));
      if (d.fail.list) return null;
      return [...vms].map(([name, state]) => ({ name, state }));
    },
    async hostMemAvailableMb() {
      if (d.memDelayMs) await new Promise((r) => setTimeout(r, d.memDelayMs));
      return d.memMb;
    },
    diskMb: 100000,
    async hostDiskAvailableMb() {
      return d.diskMb;
    },
    lastLaunch: null, // 最近一次 launch 收到的設定（含 userData 內容）
    lastScript: null, // 最近一次送進練習機執行的腳本
    async launch(name, opts = {}) {
      calls.push(`launch ${name}`);
      d.lastLaunch = { name, ...opts };
      if (d.fail.launch) return { code: 1, stdout: "", stderr: "launch failed" };
      vms.set(name, "Running");
      return { code: 0, stdout: "", stderr: "" };
    },
    async waitCloudInit() {
      return { code: 0, stdout: "status: done", stderr: "" };
    },
    scripts: [], // 每次送進練習機的 [機器名稱, 腳本]
    onExec: null, // 指定時由它決定 execScript 的回應：(name, script) => { code, stdout, stderr }
    async execScript(name, script) {
      d.lastScript = script;
      d.scripts.push([name, script]);
      if (d.fail.exec) return { code: 255, stdout: "", stderr: "ssh: connection refused" };
      if (d.onExec) return d.onExec(name, script);
      return { code: 0, stdout: d.verifyStdout, stderr: "" };
    },
    retryDelayMs: 1, // 重開機後等待回應的間隔（真驅動 5 秒）
    async restart(name) {
      calls.push(`restart ${name}`);
      if (d.fail.restart) return { code: 1, stdout: "", stderr: "restart failed" };
      if (d.restartDelayMs) await new Promise((r) => setTimeout(r, d.restartDelayMs));
      return { code: 0, stdout: "", stderr: "" };
    },
    async info(name) {
      return vms.has(name) ? { state: vms.get(name), ipv4: [`10.0.0.${[...vms.keys()].indexOf(name) + 10}`] } : null;
    },
    async remove(name) {
      calls.push(`remove ${name}`);
      if (d.fail.remove === true || d.fail.remove === name) throw new Error("remove exploded");
      vms.delete(name);
      return { code: 0, stdout: "", stderr: "" };
    },
    async start(name) {
      calls.push(`start ${name}`);
      if (d.fail.start) throw new Error("start exploded");
      vms.set(name, "Running");
      return { code: 0 };
    },
    async stop(name) {
      calls.push(`stop ${name}`);
      vms.set(name, "Stopped");
      return { code: 0 };
    },
    shell() {
      d.shells++;
      const p = new EventEmitter();
      p.stdin = new PassThrough();
      p.stdout = new PassThrough();
      p.stderr = new PassThrough();
      p.stdin.on("data", (b) => (d.typed += b));
      let dead = false;
      p.kill = () => {
        if (dead) return;
        dead = true;
        d.killed++;
        setImmediate(() => p.emit("close", 0));
      };
      setImmediate(() => {
        if (d.shellMode === "error") p.emit("error", new Error("spawn script ENOENT"));
        else p.stdout.write("ubuntu@node01:~$ ");
      });
      return p;
    },
    async resizeShell(proc, cols, rows) {
      d.resizes.push([cols, rows]);
      return true;
    },
  };
  return d;
}
