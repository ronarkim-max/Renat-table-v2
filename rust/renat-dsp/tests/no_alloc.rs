//! Steady-state realtime processing allocates nothing (AGENTS.md: no allocation in the realtime callback).
//! A counting global allocator; graphs with clusters (1-sample loop), delayed edges, control-rate nodes,
//! converters, time-range splits and a monitor fade.
use renat_dsp::{Graph, RtPlan};
use std::alloc::{GlobalAlloc, Layout, System};
use std::sync::atomic::{AtomicUsize, Ordering};

struct Counting;
static ALLOCS: AtomicUsize = AtomicUsize::new(0);
unsafe impl GlobalAlloc for Counting {
    unsafe fn alloc(&self, l: Layout) -> *mut u8 { ALLOCS.fetch_add(1, Ordering::SeqCst); System.alloc(l) }
    unsafe fn dealloc(&self, p: *mut u8, l: Layout) { System.dealloc(p, l) }
    unsafe fn realloc(&self, p: *mut u8, l: Layout, n: usize) -> *mut u8 { ALLOCS.fetch_add(1, Ordering::SeqCst); System.realloc(p, l, n) }
}
#[global_allocator]
static A: Counting = Counting;

fn plan() -> RtPlan {
    serde_json::from_value(serde_json::json!({
        "audio_hz": 8000.0, "control_hz": 200.0, "duration_s": 1.0, "loop": true,
        "nodes": [
            { "id": "lfo", "kernel": "Oscillator", "params": { "freq": 2.0, "amp": 0.5, "offset": 0.5, "phase": 0.0, "shape": "square", "bandlimit": false }, "seed": 0, "state": null, "domain": "control", "ins": ["freq_mod", "phase_mod"], "outs": ["out"],
              "breaks": [{ "param": "amp", "at": [0.0, 40.0, 80.0], "values": [0.5, 0.2, 0.5] }] },
            { "id": "env", "kernel": "Adsr", "params": { "attack_s": 0.01, "decay_s": 0.1, "sustain": 0.3, "release_s": 0.05 }, "seed": 0, "state": null, "domain": "control", "ins": ["gate"], "outs": ["out"] },
            { "id": "envA", "kernel": "ToAudio", "params": {}, "seed": 0, "state": null, "domain": "audio", "ins": ["in"], "outs": ["out"] },
            { "id": "osc", "kernel": "Oscillator", "params": { "freq": 220.0, "amp": 0.3, "offset": 0.0, "phase": 0.0, "shape": "saw", "bandlimit": true }, "seed": 0, "state": null, "domain": "audio", "ins": ["freq_mod", "phase_mod"], "outs": ["out"] },
            { "id": "sum", "kernel": "MathOp", "params": { "op": "add", "scale_a": 1.0, "b": 0.0 }, "seed": 0, "state": null, "domain": "audio", "ins": ["a", "b"], "outs": ["out"] },
            { "id": "lp", "kernel": "Biquad", "params": { "type": "lowpass", "freq": 1500.0, "q": 0.7, "gain_db": 0.0 }, "seed": 0, "state": null, "domain": "audio", "ins": ["in", "cutoff_mod"], "outs": ["out"] },
            { "id": "fb", "kernel": "MathOp", "params": { "op": "mul", "scale_a": 1.0, "b": 0.5 }, "seed": 0, "state": null, "domain": "audio", "ins": ["a", "b"], "outs": ["out"] },
            { "id": "dl", "kernel": "Delay", "params": { "delay_s": 0.01, "max_delay_s": 0.05, "feedback": 0.3, "mix": 0.5 }, "seed": 0, "state": null, "domain": "audio", "ins": ["in", "time_mod"], "outs": ["out"] },
            { "id": "lvl", "kernel": "ToControl", "params": { "mode": "rms" }, "seed": 0, "state": null, "domain": "control", "ins": ["in"], "outs": ["out"] },
            { "id": "pl", "kernel": "Place", "params": { "x": 1.0, "y": 2.0, "z": 0.0, "glide_s": 0.005, "speed_ms": 343.0, "max_dist_m": 20.0, "room_w": 5.0, "room_d": 7.0, "room_h": 3.0, "absorb": 0.4, "head": 1.0, "tail": 0.5 }, "seed": 0, "state": null, "domain": "audio", "ins": ["in", "x", "y", "z"], "outs": ["left", "right"] },
            { "id": "spk", "kernel": "AudioOut", "params": { "gain": 1.0, "mute": false }, "seed": 0, "state": null, "domain": "audio", "ins": ["left", "right"], "outs": ["out_left", "out_right"] }
        ],
        "edges": [
            { "from": "lfo", "fromPort": "out", "to": "env", "toPort": "gate", "delay": 0 },
            { "from": "env", "fromPort": "out", "to": "envA", "toPort": "in", "delay": 0 },
            { "from": "osc", "fromPort": "out", "to": "sum", "toPort": "a", "delay": 0 },
            { "from": "sum", "fromPort": "out", "to": "lp", "toPort": "in", "delay": 0 },
            { "from": "lp", "fromPort": "out", "to": "fb", "toPort": "a", "delay": 0 },
            { "from": "fb", "fromPort": "out", "to": "sum", "toPort": "b", "delay": 1 },
            { "from": "envA", "fromPort": "out", "to": "fb", "toPort": "b", "delay": 0 },
            { "from": "lp", "fromPort": "out", "to": "dl", "toPort": "in", "delay": 300 },
            { "from": "dl", "fromPort": "out", "to": "lvl", "toPort": "in", "delay": 0 },
            { "from": "dl", "fromPort": "out", "to": "spk", "toPort": "left", "delay": 0 },
            { "from": "lp", "fromPort": "out", "to": "pl", "toPort": "in", "delay": 0 },
            { "from": "envA", "fromPort": "out", "to": "pl", "toPort": "x", "delay": 0 },
            { "from": "pl", "fromPort": "right", "to": "spk", "toPort": "right", "delay": 0 }
        ],
        "externals": [{ "node": "xt", "port": "out", "domain": "audio", "data": [0.1, 0.2, 0.3, 0.2, 0.1, 0.0, -0.1, -0.2] }], "outputs": [{ "node": "spk", "port": "out_left", "channel": 0, "gain": 1.0 }, { "node": "spk", "port": "out_right", "channel": 1, "gain": 1.0 }]
    })).unwrap()
}

// one #[test]: the allocation counter is process-wide, so parallel tests would count each other
#[test]
fn no_allocation_while_playing() { steady_state_allocates_nothing(); live_repeat_and_scheduled_swap_allocate_nothing_while_playing() }

fn steady_state_allocates_nothing() {
    let mut g = Graph::new(plan(), 128).unwrap();
    assert!(!g.schedule().1.is_empty(), "the 1-sample loop runs as a cluster");
    g.monitor_fade = 64;
    let (mut l, mut r) = (vec![0f32; 128], vec![0f32; 128]);
    for _ in 0..20 { g.process(&mut [&mut l[..], &mut r[..]], 128, None, 0) }
    let before = ALLOCS.load(Ordering::SeqCst);
    for i in 0..400 {
        if i == 100 { assert!(g.monitor(Some("lp"), None)) }
        if i == 200 { assert!(g.monitor(Some("xt"), None)) } // a pre-rendered output
        if i == 260 { assert!(g.monitor(None, None)) }
        g.process(&mut [&mut l[..], &mut r[..]], if i % 3 == 0 { 37 } else { 128 }, Some(i as f64), 0);
    }
    let after = ALLOCS.load(Ordering::SeqCst);
    assert_eq!(after - before, 0, "allocations in 400 callbacks (wrapping the 1 s loop several times)");
    assert!(l.iter().any(|x| *x != 0.0));
}

fn live_repeat_and_scheduled_swap_allocate_nothing_while_playing() {
    use renat_dsp::live::SwapWhen;
    use renat_dsp::LiveGraph;
    let mut live = LiveGraph::new();
    live.loop_fade = 16;
    live.set(Box::new(Graph::new(plan(), 128).unwrap()), true, false, SwapWhen::default());
    let (mut l, mut r) = (vec![0f32; 128], vec![0f32; 128]);
    for _ in 0..10 { live.process(&mut [&mut l[..], &mut r[..]], 128, None, 8000.0); }
    // message side (allocates): a repeat of 0.1–0.3 s, then a plan at the next 2000-sample boundary
    live.ff_blocks = 1000;
    assert!(live.set_loop(Box::new(Graph::new(plan(), 128).unwrap()), 800.0, 2400.0));
    for _ in 0..4 { live.process(&mut [&mut l[..], &mut r[..]], 128, None, 8000.0); }
    let before = ALLOCS.load(Ordering::SeqCst);
    for _ in 0..200 { live.process(&mut [&mut l[..], &mut r[..]], 128, None, 8000.0); } // ~16 wraps
    assert_eq!(ALLOCS.load(Ordering::SeqCst) - before, 0, "repeat wraps allocate nothing");
    live.set(Box::new(Graph::new(plan(), 128).unwrap()), false, false, SwapWhen { every: 2000.0, ..Default::default() });
    let before = ALLOCS.load(Ordering::SeqCst);
    let mut swapped = 0;
    for _ in 0..40 { if live.process(&mut [&mut l[..], &mut r[..]], 128, None, 8000.0).is_some() { swapped += 1 } }
    assert_eq!(swapped, 1);
    assert_eq!(ALLOCS.load(Ordering::SeqCst) - before, 0, "the swap at the boundary copies numbers only");
}
