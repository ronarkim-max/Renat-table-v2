#!/usr/bin/env python3
"""Make assets/fonts/TableViewSans-latin.woff2 from the pinned Pretendard Variable (OFL-1.1, RFN "Pretendard"):
a Latin + figures subset for module views, renamed as the OFL requires of a modified version. Needs fonttools, brotli.
usage: python3 scripts/make-view-font.py"""
from pathlib import Path
from fontTools import subset
ROOT = Path(__file__).resolve().parent.parent
src = ROOT / "node_modules/pretendard/dist/web/variable/woff2/PretendardVariable.woff2"
opts = subset.Options(); opts.flavor = "woff2"; opts.layout_features = ["kern", "tnum", "ss06", "liga", "calt"]; opts.name_IDs = ["*"]; opts.notdef_outline = True
f = subset.load_font(str(src), opts)
s = subset.Subsetter(opts)
uni = list(range(0x20, 0x7f)) + list(range(0xa0, 0x100)) + [0x2013, 0x2014, 0x2018, 0x2019, 0x201c, 0x201d, 0x2026, 0x2212, 0x00b7, 0x00d7, 0x2190, 0x2191, 0x2192, 0x2193, 0x2264, 0x2265, 0x00b1, 0x00b0]
s.populate(unicodes=uni); s.subset(f)
for rec in f["name"].names:   # the Reserved Font Name may not stay on a modified version
    if rec.nameID in (1, 3, 4, 6, 16, 17, 21, 22):
        rec.string = rec.toUnicode().replace("Pretendard Variable", "Table View Sans").replace("PretendardVariable", "TableViewSans").replace("Pretendard", "Table View Sans")
out = ROOT / "assets/fonts/TableViewSans-latin.woff2"
f.save(str(out)); print(out, out.stat().st_size)
