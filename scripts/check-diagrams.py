#!/usr/bin/env python3
"""學習筆記的圖解檢查：把筆記裡每一張 <svg> 抽成獨立 HTML（套上網站淺色模式的顏色），
跑 diagram-design skill 的 self_check.py（無障礙與檔案完整性）與 verify_geometry.py（連線規則）。
用法：python3 scripts/check-diagrams.py public/learn/S1.html [更多筆記…]；任何一張有問題，結束碼為 1。
需要本機裝有 diagram-design skill（~/.claude/skills/diagram-design）；抽出的檔案放在系統暫存資料夾，印出路徑供人工看圖。"""
import re, subprocess, sys, pathlib, tempfile

SKILL = pathlib.Path.home() / ".claude/skills/diagram-design/scripts"
OUT = pathlib.Path(tempfile.gettempdir()) / "opskata-diagram-check"
OUT.mkdir(exist_ok=True)
if not (SKILL / "self_check.py").exists():
    print(f"找不到 diagram-design skill 的檢查腳本：{SKILL}")
    sys.exit(2)
CSS = (".dg-mask{fill:#f8f7f3}.dg-box{fill:#f8f7f3;stroke:#1f1f1d;stroke-width:1}.dg-store{fill:#e7e6e0;stroke:#5f5e59;stroke-width:1}"
       ".dg-focal{fill:#e0f1e7;stroke:#24b47e;stroke-width:1.5}.dg-opt{fill:none;stroke:#bdbbb2;stroke-dasharray:4 3}.dg-rule{stroke:#d6d4cc}"
       ".dg-line{fill:none;stroke:#5f5e59;stroke-width:1.2}.dg-line--accent{stroke:#24b47e}.dg-head{fill:#5f5e59}.dg-head--accent{fill:#24b47e}"
       ".dg-name{fill:#1f1f1d;font:600 13px sans-serif}.dg-sub{fill:#5f5e59;font:11px monospace}.dg-label{fill:#5f5e59;font:500 12px sans-serif}"
       ".dg-note{fill:#2b2b28;font:italic 12px sans-serif}.dg-pe--a{fill:#24b47e}.dg-pe--b{fill:#5f5e59}.dg-pe--free{fill:none;stroke:#bdbbb2}")

if len(sys.argv) < 2:
    print(__doc__)
    sys.exit(2)
bad = 0
svgs = []
for note in sys.argv[1:]:
    found = re.findall(r"<svg viewBox.*?</svg>", pathlib.Path(note).read_text(encoding="utf-8"), re.S)
    if not found:
        print(f"[FAIL] {note} 沒有任何圖（<svg viewBox=...>）")
        bad += 1
    svgs += found
for svg in svgs:
    slug = re.search(r'aria-labelledby="([a-z0-9-]+)-title', svg)
    slug = slug.group(1) if slug else f"svg{svgs.index(svg)}"
    w = re.search(r'viewBox="0 0 (\d+)', svg).group(1)
    doc = (f'<!DOCTYPE html><html lang="zh-Hant"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0">'
           f'<title>{slug}</title><style>body{{background:#f8f7f3}}.diagram-container{{width:100%;overflow-x:auto}}'
           f'svg{{width:100%;min-width:{w}px;display:block}}{CSS}</style></head><body><div class="diagram-container">{svg}</div></body></html>')
    f = OUT / f"{slug}.html"
    f.write_text(doc, encoding="utf-8")
    for tool in ("self_check.py", "verify_geometry.py"):
        r = subprocess.run([sys.executable, str(SKILL / tool), str(f)], capture_output=True, text=True)
        status = "OK" if r.returncode == 0 else "FAIL"
        bad += r.returncode != 0
        print(f"[{status}] {slug} {tool}")
        if r.returncode:
            print(r.stdout[-2000:], r.stderr[-1000:])
print(f"抽出的圖放在 {OUT}（可用瀏覽器打開人工檢查）")
sys.exit(1 if bad else 0)
