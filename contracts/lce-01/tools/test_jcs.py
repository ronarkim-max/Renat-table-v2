"""RFC 8785 conformance of the shared canonicalizer (run by both repositories: `python -m pytest contracts/lce-01/tools`).

Vectors: contracts/lce-01/vectors/rfc8785 (official, Apache-2.0, see SOURCE.md).
Numbers: set RENAT_JCS_NUMBERS=/path/es6testfile*.txt to also stream the official ES6 number file.
"""
import os
import struct
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import lce_conformance as c  # noqa: E402

VEC = Path(__file__).resolve().parent.parent / "vectors" / "rfc8785"


class RFC8785(unittest.TestCase):
    def test_official_vectors(self):
        names = sorted(p.name[:-len(".input.json")] for p in VEC.glob("*.input.json"))
        self.assertGreaterEqual(len(names), 6)
        for n in names:
            src = (VEC / f"{n}.input.json").read_text(encoding="utf-8")
            want = (VEC / f"{n}.output.json").read_bytes().rstrip(b"\n")
            self.assertEqual(c.canonical(c.loads_strict(src)).encode("utf-8"), want, n)

    def test_number_edges(self):
        cases = {0.0: "0", -0.0: "0", 5e-324: "5e-324", 1.7976931348623157e308: "1.7976931348623157e+308",
                 1e21: "1e+21", 1e20: "100000000000000000000", 1e-6: "0.000001", 1e-7: "1e-7",
                 9007199254740993: "9007199254740992", 0.1 + 0.2: "0.30000000000000004", -1.5e-10: "-1.5e-10"}
        for v, s in cases.items():
            self.assertEqual(c.canonical(v), s, repr(v))
        for bad in (float("nan"), float("inf")):
            with self.assertRaises(c.LCEError):
                c.canonical(bad)

    def test_strict_parse(self):
        for bad in ['{"a":1,"a":2}', '{"a":{"b":1,"b":1}}', '["\\ud800"]', '{"\\udc00":1}', '[NaN]', '[Infinity]', '[1e400]']:
            with self.assertRaises((c.LCEError, ValueError), msg=bad):
                c.loads_strict(bad)
        self.assertEqual(c.canonical(c.loads_strict('{"\\ud83d\\ude02":1,"\\u20ac":2}')), '{"€":2,"😂":1}')

    @unittest.skipUnless(os.environ.get("RENAT_JCS_NUMBERS"), "official ES6 number file not provided")
    def test_es6_number_file(self):
        n = 0
        with open(os.environ["RENAT_JCS_NUMBERS"], encoding="ascii") as f:
            for line in f:
                h, want = line.rstrip("\n").split(",")
                v = struct.unpack(">d", bytes.fromhex(h.zfill(16)))[0]
                if v != v or v in (float("inf"), float("-inf")):
                    continue
                self.assertEqual(c._jcs_number(v), want, h)
                n += 1
        self.assertGreater(n, 0)


if __name__ == "__main__":
    unittest.main()
