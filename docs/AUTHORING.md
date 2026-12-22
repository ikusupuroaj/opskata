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
- 練習頁不勾「隨機出題」時用 `default`（固定練習），勾了每次建立都重抽；模擬考試一律重抽。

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
- **模擬考試會把主機改名**（第 5 題的 node01 變成 `q05-node01`，題目文字與考生照做的指令都跟著換；原本的名稱在 `/etc/hosts` 仍可用）。所以驗收腳本**不要用字串比對主機名稱**（例如設定檔裡寫的 NFS 伺服器、ssh 的 HostName、`$(hostname)`）：改成把兩邊都用 `getent ahostsv4` 換成位址再比（範例見 `labs/lfcs-storage-nfs/check-node01.sh` 的 `same_host`）。新題目除了一般 selftest，也要跑 `node scripts/selftest-lab.js <id> --exam`（建好後改成考試名稱、標準解答裡的主機名稱也換掉再驗收）。
- 驗收與解答腳本會先存成練習機裡的暫存檔再執行（執行完刪除），所以腳本裡用 `ssh`、`read` 不會吃掉後面的內容。
- 範例見 `test/labs/`（後端能力的測試用題目，不會出現在入口頁）：`probe-disk-reboot`（磁碟＋網卡＋重開機）、`probe-multi`（base＋Fedora node01）、`probe-fedora`。

**改完題目要跑兩項檢查**：

```bash
node scripts/check-labs.js                          # 格式檢查（npm test 也會跑），本機即可
node scripts/selftest-lab.js <題目 id> --rounds 3   # 在練習主機上：開測試機 → 作答前應全錯 → 跑標準解答 → 應全對
```

`selftest-lab.js` 的測試機名稱以 `lptest-` 開頭（後端不會當孤兒刪掉），每輪約 30 秒（多台主機約 1.5 分鐘），結束或按 Ctrl+C 都會自動刪除。測 `labs/` 以外的題目加 `--labs-root <資料夾>`（例如先把 `test/labs` 同步到主機的 `state/probe-labs`）。

## 學習筆記（基礎學習）

> 完整的製作流程（分工、實機檢查、審查、交辦範本、已踩過的坑）在專案資料夾的 `C_500_LFCS_Prep/NOTE_PRODUCTION.md`；這裡是格式重點與工具用法。

網站分三個入口：首頁 `index.html` → 基礎學習 `learn/`、題目練習 `practice.html`、模擬考試 `exam.html`。學習筆記一項能力一頁，放在 `public/learn/<代號>.html`（例如 `S1.html`）；代號和題目 `lab.json` 的 `competencyId` 相同，基礎篇用 B1～B6。

新增一份筆記：
1. 複製一份現有筆記改內容；`<article class="note" data-comp="代號">` 要對上檔名。基礎篇沒有自己的題目，用 `data-related="U1,U4"` 指定要列出哪些能力的題目。
2. 十個段落固定（`h2` 的 id 依序是 exam、concept、commands、steps、persist、trouble、docs、rhel、quiz、practice），`npm test` 會檢查。
3. 要學員照著打的指令放在 `<pre data-run><code>…</code></pre>`，依序就是一支可以執行的腳本；在 `public/assets/js/lfcs.js` 的 `NOTES` 加上代號，清單頁、題目練習頁、練習頁、模擬考試成績頁就會出現連結。
4. 實機檢查：`scripts/note-vm.sh <帳號@練習主機> public/learn/S1.html --disks 1G,1G --after-reboot 'findmnt /srv/web'` 會開一台全新的 Ubuntu 24.04 測試機、準備環境、依序執行所有 `data-run` 區塊（任何一行失敗就停）、需要時重開機再檢查，最後刪掉測試機。`--disks` 建練習磁碟（loop10 起，和練習機同一段程式，開機自動接回），`--prelude` 加其他準備指令（現有 `note-preludes/dummy-ens4.sh` 假網卡），`--keep` 保留測試機。底層是 `scripts/run-note.js`（只把指令抽成腳本）。每題該用哪些選項見 `NOTE_PRODUCTION.md` 第 5 節。圖的檢查：`python3 scripts/check-diagrams.py public/learn/*.html`。
5. 內容以 Ubuntu 為主、指令盡量通用，RHEL 系的不同寫在「RHEL 系差異」框。參考書籍只當題材，不複製原文與範例。
6. 圖解：抽象的觀念（分層、流程、判斷）每份至少 1～2 張，照 diagram-design skill 的規範畫成內嵌 SVG（`<figure class="fig"><div class="fig__wrap"><svg viewBox="0 0 736 高度">`，下方 `<figcaption>圖 N　說明</figcaption>`）。顏色與字型只用 style.css「筆記圖解」那組 class（`.dg-box`、`.dg-focal`、`.dg-line`、`.dg-name`、`.dg-sub`…），不寫死顏色，深淺色模式才會跟著切換；每張圖要有 `<title>` 與 `<desc>`，id 用筆記代號當前綴（例如 `lvm-`、`n1-`）。範本見 S1.html 的兩張圖。
7. 讀者與文字：讀者設定為不懂 Linux 的人，名詞第一次出現就用白話解釋、先講為什麼再講怎麼做；寫完用 speak-human-tw 去 AI 味（直接改，程式碼、指令、數字、連結不動）。細節見 NOTE_PRODUCTION.md 原則 8、9。
8. 延伸閱讀：放在第 7 段後面（`<h3>`，不要新增 `<h2>`），只連官方或權威文件（Ubuntu Server 文件、manpages.ubuntu.com、man7.org；RHEL 文件不放），每個連結都要實際打開確認；不嵌入別人的圖片或文字。

## 程式結構

```
server/server.js            HTTP、API、SSE 進度、WebSocket 終端機
server/lifecycle.js         建立／開關機／刪除與自動規則
server/exam.js              模擬考試：抽題、計時、邊考邊開、騰出記憶體、共用 base 與主機改名、批改
server/exam-base.yaml       模擬考試共用 base 的 cloud-init
server/params.js            題目的可變數字（抽值、填值）與題目格式檢查
server/license.js           授權檢查接點（開源版一律通過）
installer/opskata.sh        安裝與管理程式原始碼（全螢幕選單）
scripts/build-installer.sh  產生單一檔案安裝程式 dist/opskata
scripts/check-labs.js       題目格式檢查
scripts/selftest-lab.js     標準解答自動測試（在練習主機上執行）
scripts/run-note.js         學習筆記的指令抽成腳本，給測試機實際執行
scripts/note-vm.sh          開全新測試機跑筆記指令（實機檢查）
scripts/note-preludes/      實機檢查的其他準備指令（假網卡；練習磁碟用 note-vm.sh --disks）
scripts/check-diagrams.py   學習筆記圖解檢查（diagram-design 的 self_check、verify_geometry）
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
public/learn/<代號>.html     學習筆記；清單與考試範圍在 public/assets/js/lfcs.js
DESIGN.md                   視覺規範（來源：awesome-design-md，supabase 風格，只借用設計語言）
```
