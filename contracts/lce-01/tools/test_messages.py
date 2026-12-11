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


def test_resume_check_names_a_missing_step():
    """A fixture whose @resume_equals_uninterrupted names a step the case did not run fails with a reason (it crashed)."""
    case = {"id": "r", "expect": {"@resume_equals_uninterrupted": {"a": 0, "b": [1, 5], "port": "out", "atol": 0}}}
    res = {"results": [{"op": "step", "ok": True, "value": {"out": [1.0]}}, {"op": "step", "ok": True, "value": {"out": [1.0]}}]}
    r = c.score_case({}, case, res)
    assert not r["ok"] and "step 5 does not exist (the case ran 2 step(s))" in r["fails"][0]


def test_resume_check_names_a_missing_port():
    case = {"id": "r", "expect": {"@resume_equals_uninterrupted": {"a": 0, "b": [1], "port": "out", "atol": 0}}}
    res = {"results": [{"op": "step", "ok": True, "value": {"out": [1.0]}}, {"op": "step", "ok": True, "value": {"x": [1.0]}}]}
    r = c.score_case({}, case, res)
    assert not r["ok"] and "step 1 has no output 'out'" in r["fails"][0]
