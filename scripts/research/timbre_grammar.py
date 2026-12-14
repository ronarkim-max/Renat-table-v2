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
import json
import os

SR = 48000

# (name, init, min, max, log?)
BASE = [("f0", 220.0, 25.0, 4000.0, True), ("amp", 0.3, 0.001, 1.5, True), ("att", 0.002, 0.0002, 0.08, True), ("dec", 0.4, 0.01, 6.0, True)]
WIDE = os.environ.get("GRAMMAR", "v1") != "v1"   # v3: ranges widened (v1's answers sat on their bounds)
PM1 = [("r1", 2.0, 0.0625 if WIDE else 0.25, 32.0 if WIDE else 16.0, True), ("i1", 1.0, 0.001, 60.0 if WIDE else 25.0, True), ("d1", 0.3, 0.005, 6.0, True)]
PM2 = [("r2", 3.0, 0.0625 if WIDE else 0.25, 32.0 if WIDE else 16.0, True), ("i2", 0.5, 0.001, 60.0 if WIDE else 25.0, True), ("d2", 0.3, 0.005, 6.0, True)]
FB = [("fb", 0.2, 0.001, 4.0 if WIDE else 2.5, True)]
WS = [("drive", 1.5, 0.1, 100.0 if WIDE else 30.0, True)]
LP = [("fc", 4000.0, 60.0, 19000.0, True), ("q", 1.0, 0.3 if WIDE else 0.5, 40.0 if WIDE else 20.0, True)]
# v3 blocks: a phase-distorted carrier (its phase bent by pd), a ring modulator, filtered noise (for breath and grit)
PD = [("pd", 0.3, 0.001, 0.95, True)]
RM = [("rr", 1.5, 0.0625, 32.0, True), ("rmix", 0.5, 0.001, 1.0, True)]
NZ = [("nz", 0.05, 0.0001, 2.0, True), ("nf", 3000.0, 60.0, 19000.0, True), ("nq", 2.0, 0.3, 40.0, True), ("nd", 0.1, 0.002, 4.0, True)]

STRUCTURES = [dict(d=d, f=f, w=w, r=r) for d, f, w, r in itertools.product((0, 1, 2), (0, 1), (0, 1), (0, 1))]


def name(s: dict) -> str:
    w = s["w"]
    return (f"pm{s['d']}" + ("+pd" if s.get("pd") else "") + ("+fb" if s["f"] else "") + ("+ws" if w == 1 else "+fold" if w == 2 else "")
            + ("+rm" if s.get("rm") else "") + ("+nz" if s.get("nz") else "") + ("+lp" if s["r"] else ""))


LIB = json.load(open(os.environ["LIB"]))["concepts"] if os.environ.get("LIB") else []


def edits(s: dict) -> list[dict]:
    """Every structure one edit away (v3): add, remove or switch one block — the moves of discrete invention; with a
    library (LIB, timbre_library.py) also each learned concept added whole in one move."""
    out = [{**s, **c["add"]} for c in LIB if any(s.get(k, 0) != v for k, v in c["add"].items())]
    for d in (0, 1, 2):
        if d != s["d"]: out.append({**s, "d": d})
    for k in ("f", "r", "pd", "rm", "nz"):
        out.append({**s, k: 0 if s.get(k) else 1})
    for w in (0, 1, 2):
        if w != s["w"]: out.append({**s, "w": w})
    return out


def params(s: dict) -> list[tuple]:
    P = list(BASE)
    if s["d"] >= 1: P += PM1
    if s["d"] >= 2: P += PM2
    if s["f"]: P += FB
    if s["w"]: P += WS
    if s["r"]: P += LP
    if s.get("pd"): P += PD
    if s.get("rm"): P += RM
    if s.get("nz"): P += NZ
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
    if s.get("pd"):
        # the carrier's phase bent (Casio-style phase distortion, smooth): its harmonics grow with pd
        L[-1] = L[-1].replace("sin(2 * ma.PI * acc(f0)", "sin(2 * ma.PI * (acc(f0) + pd * sin(2 * ma.PI * acc(f0)) / (2 * ma.PI))")
    sig = "car"
    if s["w"] == 1:
        L.append('ws(x) = ma.tanh(drive * x) / ma.tanh(drive);'); sig = f"ws({sig})"
    elif s["w"] == 2:
        L.append('ws(x) = sin(drive * x);'); sig = f"ws({sig})"
    if s.get("rm"):
        sig = f"({sig} * (1 - rmix + rmix * sin(2 * ma.PI * acc(f0 * rr))))"
    if s.get("nz"):
        sig = f"({sig} + nz * exp(0 - t / nd) * (no.noise : fi.resonbp(nf, nq, 1)))"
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
