"""Extract Master Terminal's embedded dataset into ATLAS data files.

Usage: python -I scripts/import_masterterminal.py /path/to/masterterminal

Reads the JSON inside <script id="dataset"> of classic/index.html and writes:
  data/xasset/markets.json   daily series (FRED, Cboe, Binance archive, DefiLlama)
  data/xasset/research.json  RFSD forecasts, public-call audit, registry, results
Values are copied unchanged; nothing is recomputed or filled in.
The output folder is gitignored: the FRED (S&P 500, Nasdaq) and Cboe series carry
redistribution terms, so they are not committed. /api/xasset fetches fresh copies at runtime
and uses these files only as a fallback.
"""
import json, re, sys
from pathlib import Path

src = Path(sys.argv[1]) / "classic" / "index.html"
html = src.read_text(encoding="utf-8")
m = re.search(r'<script[^>]*id="dataset"[^>]*>(.*?)</script>', html, re.S)
if not m:
    sys.exit("dataset script not found")
data = json.loads(m.group(1))
out = Path(__file__).resolve().parent.parent / "data" / "xasset"
out.mkdir(parents=True, exist_ok=True)
dump = lambda obj, name: (out / name).write_text(json.dumps(obj, separators=(",", ":")), encoding="utf-8")
dump({"source": "masterterminal classic/index.html", "markets": data["markets"]}, "markets.json")
dump({k: data[k] for k in ("forecasts", "audit", "registry", "results")}, "research.json")
for p in sorted(out.iterdir()):
    print(p.name, p.stat().st_size)
