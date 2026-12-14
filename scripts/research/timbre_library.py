"""
Library learning for synthesis structures (V2-IMPL-63): concepts are blocks that recur together in the structures the
search found best (its answers on a learning set), promoted as compound edits — one move that adds a whole concept —
so a later search reaches them in one step instead of two. Learned from one target set, judged on another (held out),
at equal time with and without the library (timbre_search.py LIB=…).
  python3 scripts/research/timbre_library.py <report.json> <library.json>     MIN (3): answers a pair must appear in
"""
import itertools
import json
import os
import sys

BLOCKS = {"f": "fb", "w1": "ws", "w2": "fold", "r": "lp", "pd": "pd", "rm": "rm", "nz": "nz"}


def blocks(name: str) -> set[str]:
    return set(name.split("+")[1:])


rep = json.load(open(sys.argv[1]))
answers = [t["arms"]["search"]["structure"] for t in rep["targets"].values()]
cnt: dict[tuple, int] = {}
for a in answers:
    for p in itertools.combinations(sorted(blocks(a)), 2):
        cnt[p] = cnt.get(p, 0) + 1
MIN = int(os.environ.get("MIN", "3"))
key = {"fb": ("f", 1), "ws": ("w", 1), "fold": ("w", 2), "lp": ("r", 1), "pd": ("pd", 1), "rm": ("rm", 1), "nz": ("nz", 1)}
lib = []
for (a, b), n in sorted(cnt.items(), key=lambda kv: -kv[1]):
    if n < MIN or key[a][0] == key[b][0]: continue
    lib.append({"name": f"{a}+{b}", "add": dict([key[a], key[b]]), "answers": n})
json.dump({"from": sys.argv[1], "answers": answers, "concepts": lib}, open(sys.argv[2], "w"), indent=1)
print(json.dumps(lib))
