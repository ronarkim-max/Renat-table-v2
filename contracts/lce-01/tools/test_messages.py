"""Failure messages carry the observed value (ported from contracts/lce-01-draft1 ee76fc7)."""
import os, sys
sys.path.insert(0, os.path.dirname(__file__))
import lce_conformance as c


def test_approx_message_shows_observed():
    fails = c.check("out", [1.0, 2.0, 3.0, 4.0, 5.0], [{"check": "approx", "value": [0, 0, 0, 0, 0], "atol": 1e-6}])
    assert fails and "observed [1, 2, 3, 4, ...] (n=5, last=5)" in fails[0]


def test_bounds_message_shows_observed():
    fails = c.check("out", [0.5, 9.0], [{"check": "bounds", "min": 0, "max": 1}])
    assert fails and "observed [0.5, 9] (n=2, last=9) outside [0, 1]" in fails[0]


def test_passing_check_unchanged():
    assert c.check("out", [0.5], [{"check": "bounds", "min": 0, "max": 1}]) == []
