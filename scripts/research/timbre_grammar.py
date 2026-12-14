"""
A grammar of synthesis structures for timbre inverse design (V2-IMPL-59): every structure is a Faust program whose
numbers are sliders — what a gradient moves and what a person edits afterwards. A one-shot voice:

  phase-modulation depth d ∈ {0, 1, 2} (a carrier, a modulator on it, a modulator on the modulator), each modulator's
  index decaying with its own time; f: self-feedback on the last oscillator (feedback PM, the chaotic family); w: a
  waveshaper (tanh with a drive); r: a resonant low-pass (cutoff and Q). Envelope: attack and decay.

Oscillators are written as their phase accumulators (no lookup tables), so the program is differentiable in every
frequency and ratio (faustax: Faust → JAX). The same program, with the fitted values written into its sliders, is
what the Table plays.
"""
from __future__ import annotations

import itertools

SR = 48000

# (name, init, min, max, log?)
BASE = [("f0", 220.0, 25.0, 4000.0, True), ("amp", 0.3, 0.001, 1.5, True), ("att", 0.002, 0.0002, 0.08, True), ("dec", 0.4, 0.01, 6.0, True)]
PM1 = [("r1", 2.0, 0.25, 16.0, True), ("i1", 1.0, 0.001, 25.0, True), ("d1", 0.3, 0.005, 6.0, True)]
PM2 = [("r2", 3.0, 0.25, 16.0, True), ("i2", 0.5, 0.001, 25.0, True), ("d2", 0.3, 0.005, 6.0, True)]
FB = [("fb", 0.2, 0.001, 2.5, True)]
WS = [("drive", 1.5, 0.1, 30.0, True)]
LP = [("fc", 4000.0, 60.0, 19000.0, True), ("q", 1.0, 0.5, 20.0, True)]

STRUCTURES = [dict(d=d, f=f, w=w, r=r) for d, f, w, r in itertools.product((0, 1, 2), (0, 1), (0, 1), (0, 1))]


def name(s: dict) -> str:
    return f"pm{s['d']}" + ("+fb" if s["f"] else "") + ("+ws" if s["w"] else "") + ("+lp" if s["r"] else "")


def params(s: dict) -> list[tuple]:
    P = list(BASE)
    if s["d"] >= 1: P += PM1
    if s["d"] >= 2: P += PM2
    if s["f"]: P += FB
    if s["w"]: P += WS
    if s["r"]: P += LP
    return P


def sliders(s: dict, v: dict | None = None) -> list[str]:
    v = v or {}
    out = []
    for k, init, lo, hi, lg in params(s):
        x = min(hi, max(lo, v.get(k, init)))
        out.append(f'{k} = hslider("{k}{"[scale:log]" if lg else ""}", {x:.9g}, {lo}, {hi}, 0.000000001);')
    return out


def body(s: dict) -> str:
    """The voice: t is the time since the note; each oscillator its own phase accumulator."""
    L = ['t = ba.time / ma.SR;',
         'acc(f) = f / ma.SR : (+ : ma.frac) ~ _;',
         'env = (1 - exp(0 - t / att)) * exp(0 - t / dec);']
    d, f = s["d"], s["f"]
    # the innermost oscillator first; feedback (if any) is on the innermost oscillator
    if d == 0:
        inner = "f0"
        if f:
            L.append('car = (\\(y).(sin(2 * ma.PI * acc(f0) + fb * y))) ~ _;')
        else:
            L.append('car = sin(2 * ma.PI * acc(f0));')
    else:
        mods = [("r1", "i1", "d1")] + ([("r2", "i2", "d2")] if d >= 2 else [])
        # innermost = the last modulator
        r, i, dd = mods[-1]
        if f:
            L.append(f'm{len(mods)} = (\\(y).(sin(2 * ma.PI * acc(f0 * {r}) + fb * y))) ~ _;')
        else:
            L.append(f'm{len(mods)} = sin(2 * ma.PI * acc(f0 * {r}));')
        L.append(f'k{len(mods)} = {i} * exp(0 - t / {dd});')
        for j in range(len(mods) - 1, 0, -1):
            r, i, dd = mods[j - 1]
            L.append(f'm{j} = sin(2 * ma.PI * acc(f0 * {r}) + k{j + 1} * m{j + 1});')
            L.append(f'k{j} = {i} * exp(0 - t / {dd});')
        L.append('car = sin(2 * ma.PI * acc(f0) + k1 * m1);')
    sig = "car"
    if s["w"]:
        L.append('ws(x) = ma.tanh(drive * x) / ma.tanh(drive);'); sig = f"ws({sig})"
    if s["r"]:
        sig = f"({sig} : fi.resonlp(fc, q, 1))"
    L.append(f'voice = {sig} * env * amp;')
    return "\n".join(L)


def program(s: dict, v: dict | None = None) -> str:
    """The editable program (sliders at the fitted values): what the Table plays and a person changes."""
    return "\n".join(['import("stdfaust.lib");', *sliders(s, v), body(s), 'process = voice;'])


def jax_program(s: dict) -> str:
    """For faustax: one dummy input (its loss feeds the same input shape to every structure)."""
    return "\n".join(['import("stdfaust.lib");', *sliders(s), body(s), 'process(x) = voice + 0 * x;'])
