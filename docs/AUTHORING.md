# 新增或修改題目

每題一個資料夾 `labs/<id>/`，四個檔案：`lab.json`、`cloud-init.yaml`、`check.sh`（驗收）、`solution.sh`（標準解答，自動測試用）。

**可變數字**：題目裡會變的地方寫在 `lab.json` 的 `params`，每項三種寫法擇一，都要給 `default`：

```json
"params": {
  "staff":  { "choices": ["alice", "carol", "emma"], "default": "alice" },
  "uid":    { "int": [2000, 2990], "step": 10, "default": 2000 },
  "expire": { "date": ["2027-01-31", "2028-12-31"], "default": "2027-12-31" }
}
```

- 題目文字（情境、實考題型、步驟、提示）與 cloud-init 用 `{{staff}}` 引用；cloud-init 裡請加引號寫成 `'{{expire}}'`。
- `check.sh`、`solution.sh` 用 shell 變數 `$P_staff`（後端執行前加在腳本最前面）。
- 值只能用英數字與 `. _ / : @ + -`，不能以 `-` 開頭。
- 練習頁不勾「隨機出題」時用 `default`（固定練習），勾了每次建立都重抽；模擬考一律重抽。

**練習環境欄位**（2026-12-03 階段二；實作在 `server/labenv.js`，網站與自動測試共用）：

| 欄位 | 寫法 | 效果 |
|---|---|---|
| `vms[].image` | `"24.04"` 或 `"fedora"` | Fedora 45，SELinux enforcing，登入帳號同樣是 `ubuntu`。cloud-init 寫的 `hostname` 會生效（後端自動補 `prefer_fqdn_over_hostname: false`） |
| `vms[].disks` | `["1G","1G"]`（1～4 顆，每顆 100M～4G） | 練習機裡用檔案模擬磁碟，開機自動接成 `/dev/loop10`、`/dev/loop11`…；LVM、fstab 重開機後仍在。練習機硬碟會自動加大同樣的量 |
| `vms[].nics` | `2`（1～3） | 多幾張不設 IP 的網卡（`ens4`、`ens5`…），接到 `LAB_EXTRA_NETWORK`（預設 `mpqemubrzone2`；Multipass 1.17 啟動時自動建立 `mpqemubrzone1～3`，opskata 不建網橋。環境評分會檢查這個網橋在不在，找不到只警告、不擋安裝） |
| `warmup` | `true` | 暖身題：不寫 `competencyId`，入口頁放在最上方的暖身卡片，不算進「已完成 X／Y 題」 |
| `steps[].afterReboot` | `true` | 按「驗證」時：先檢查一次 → 重開所有練習機（約 10 秒）→ 再檢查一次；這一步取重開機後的結果，其他步驟取重開機前的結果 |
| 多台主機 | `vms` 放 2 台以上，`terminal: "base"` | 建立後自動在各台 `/etc/hosts` 寫入彼此名稱，base 產生 ssh 金鑰放到其他各台並記下指紋，學員在 base 直接 `ssh node01` |
| `checks`／`solutions` | `{ "base": "check-base.sh", "node01": "check-node01.sh" }` | 每台跑自己的驗收／解答腳本，結果合併；沒寫時 `verifyOn` 那台跑 `check.sh`／`solution.sh` |

- 多台主機輸出同一個步驟 id 時合併：任何一台不通過就不通過。同一題同時只批改一次（批改中再按「驗證」會被擋下）。
- Fedora 的 cloud-init 只放行已知的「設主機名稱重試」警告；其他可恢復錯誤（例如 runcmd 失敗）仍算建立失敗。**Fedora＋練習磁碟（`disks`）尚未實測**，要用時先跑 selftest。
- **模擬考會把主機改名**（第 5 題的 node01 變成 `q05-node01`，題目文字與考生照做的指令都跟著換；原本的名稱在 `/etc/hosts` 仍可用）。所以驗收腳本**不要用字串比對主機名稱**（例如設定檔裡寫的 NFS 伺服器、ssh 的 HostName、`$(hostname)`）：改成把兩邊都用 `getent ahostsv4` 換成位址再比（範例見 `labs/lfcs-storage-nfs/check-node01.sh` 的 `same_host`）。新題目除了一般 selftest，也要跑 `node scripts/selftest-lab.js <id> --exam`（建好後改成考試名稱、標準解答裡的主機名稱也換掉再驗收）。
- 驗收與解答腳本會先存成練習機裡的暫存檔再執行（執行完刪除），所以腳本裡用 `ssh`、`read` 不會吃掉後面的內容。
- 範例見 `test/labs/`（後端能力的測試用題目，不會出現在入口頁）：`probe-disk-reboot`（磁碟＋網卡＋重開機）、`probe-multi`（base＋Fedora node01）、`probe-fedora`。

**改完題目要跑兩項檢查**：

```bash
node scripts/check-labs.js                          # 格式檢查（npm test 也會跑），本機即可
node scripts/selftest-lab.js <題目 id> --rounds 3   # 在練習主機上：開測試機 → 作答前應全錯 → 跑標準解答 → 應全對
```

`selftest-lab.js` 的測試機名稱以 `lptest-` 開頭（後端不會當孤兒刪掉），每輪約 30 秒（多台主機約 1.5 分鐘），結束或按 Ctrl+C 都會自動刪除。測 `labs/` 以外的題目加 `--labs-root <資料夾>`（例如先把 `test/labs` 同步到主機的 `state/probe-labs`）。

## 程式結構

```
server/server.js            HTTP、API、SSE 進度、WebSocket 終端機
server/lifecycle.js         建立／開關機／刪除與自動規則
server/exam.js              模擬考：抽題、計時、邊考邊開、騰出記憶體、共用 base 與主機改名、批改
server/exam-base.yaml       模擬考共用 base 的 cloud-init
server/params.js            題目的可變數字（抽值、填值）與題目格式檢查
server/license.js           授權檢查接點（開源版一律通過）
installer/opskata.sh        安裝與管理程式原始碼（全螢幕選單）
scripts/build-installer.sh  產生單一檔案安裝程式 dist/opskata
scripts/check-labs.js       題目格式檢查
scripts/selftest-lab.js     標準解答自動測試（在練習主機上執行）
scripts/vm-guard.nft        練習機網路限制（只能連外網；安裝程式會套用）
scripts/vm-guard.sh         安裝／狀態／移除上面的限制
scripts/vm-guard-check.sh   開測試機實測網路限制
scripts/ctl.sh              啟動／停止後端
server/ws.js                最小 WebSocket 實作
server/drivers/multipass.js 環境驅動（之後可替換成雲端 VM）
labs/<id>/lab.json          題目：情境、步驟、三層提示、VM 清單（vms）
labs/<id>/cloud-init.yaml   練習機初始設定
labs/<id>/check.sh          驗收腳本（只讀取狀態，輸出 PASS|FAIL <步驟> <說明>）
labs/<id>/solution.sh       標準解答（自動測試用）
public/                     網頁（HTML／CSS／JS 三檔案形式，第三方元件自行託管於 vendor/）
DESIGN.md                   視覺規範（來源：awesome-design-md，supabase 風格，只借用設計語言）
```
