# Table View Sans (Latin subset)

The type used inside module views (sandboxed frames that load nothing from outside). It covers Latin letters, figures
(tabular figures included) and the punctuation a control needs, at 32 KB, with the variable weight axis.

It is a **modified version of Pretendard Variable** (© Kil Hyung-jin, SIL Open Font License 1.1, with Reserved Font
Name "Pretendard"): a subset of its glyphs, renamed as the licence requires for a modified version. The licence is
`LICENSE-TableViewSans.txt` (the original Pretendard licence, unchanged). Made by `scripts/make-view-font.py`.
Korean in a view falls back to the system font (Pretendard's Korean subsets are too large to put in every frame).
