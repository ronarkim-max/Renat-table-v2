//! A take marked live (take 0.1.2): the Rust graph plays the live input in its place while one is given, at the
//! take's gain, sample for sample with the callback; without one, the recording — as the TypeScript RtGraph
//! (test/take.test.ts). The plan is the one the host builds (tests/fixtures/live-plan.json, recording cut short).
use renat_dsp::{Graph, RtPlan};

#[test]
fn live_input_replaces_the_take_while_given() {
    let plan: RtPlan = serde_json::from_str(include_str!("fixtures/live-plan.json")).unwrap();
    let rec = plan.externals[0].data.clone();
    let mut g = Graph::new(plan, 128).unwrap();
    let (mut l, mut r) = (vec![0f32; 128], vec![0f32; 128]);
    g.process(&mut [&mut l[..], &mut r[..]], 128, None, 0);
    for i in 0..128 { assert!((l[i] as f64 - rec[i]).abs() < 1e-6, "recording at {i}") }
    let mic: Vec<f32> = (0..128).map(|i| (0.8 * (i as f64 / 5.0).cos()) as f32).collect();
    g.set_live_input(Some(&mic));
    g.process(&mut [&mut l[..], &mut r[..]], 128, None, 0);
    for i in 0..128 { assert!((l[i] - 0.5 * mic[i]).abs() < 1e-6, "live at {i}") }
    g.set_live_input(None);
    g.process(&mut [&mut l[..], &mut r[..]], 128, None, 0);
    for i in 0..128 { assert!((l[i] as f64 - rec[256 + i]).abs() < 1e-6, "recording again at {i}") }
}

/// Behind a delayed edge the live input is delayed like the recording (test/take.test.ts, same numbers).
#[test]
fn live_input_behind_a_delayed_edge_is_delayed() {
    let mut plan: RtPlan = serde_json::from_str(include_str!("fixtures/live-plan.json")).unwrap();
    let d = 50usize;
    for e in plan.edges.iter_mut() { e.delay = d as f64 }
    let rec = plan.externals[0].data.clone();
    let rd = |q: isize| if q >= 0 { rec[q as usize] } else { 0.0 };
    let mut g = Graph::new(plan, 128).unwrap();
    let (mut l, mut r) = (vec![0f32; 128], vec![0f32; 128]);
    g.process(&mut [&mut l[..], &mut r[..]], 128, None, 0);
    for i in 0..128 { assert!((l[i] as f64 - rd(i as isize - d as isize)).abs() < 1e-6, "delayed recording at {i}") }
    let mic: Vec<f32> = (0..128).map(|i| (0.8 * (i as f64 / 5.0).cos()) as f32).collect();
    g.set_live_input(Some(&mic));
    g.process(&mut [&mut l[..], &mut r[..]], 128, None, 0);
    for i in 0..128 {
        let want = if i < d { rd(128 + i as isize - d as isize) } else { 0.5 * mic[i - d] as f64 };
        assert!((l[i] as f64 - want).abs() < 1e-6, "delayed live at {i}")
    }
    g.set_live_input(None);
    g.process(&mut [&mut l[..], &mut r[..]], 128, None, 0);
    for i in 0..128 { assert!((l[i] as f64 - rd(256 + i as isize - d as isize)).abs() < 1e-6, "delayed recording again at {i}") }
}

/// Listening to the live take alone hears the live input while one is given, else its recording.
#[test]
fn listening_to_a_live_take_hears_the_live_input() {
    let plan: RtPlan = serde_json::from_str(include_str!("fixtures/live-plan.json")).unwrap();
    let rec = plan.externals[0].data.clone();
    let mut g = Graph::new(plan, 128).unwrap();
    assert!(g.monitor(Some("mic"), None));
    let (mut l, mut r) = (vec![0f32; 128], vec![0f32; 128]);
    g.process(&mut [&mut l[..], &mut r[..]], 128, None, 0);
    for i in 0..128 { assert!((r[i] as f64 - rec[i]).abs() < 1e-6, "listening: recording at {i}") }
    let mic: Vec<f32> = (0..128).map(|i| (0.8 * (i as f64 / 5.0).cos()) as f32).collect();
    g.set_live_input(Some(&mic));
    g.process(&mut [&mut l[..], &mut r[..]], 128, None, 0);
    for i in 0..128 { assert!((r[i] - 0.5 * mic[i]).abs() < 1e-6, "listening: live at {i}") }
}

/// A live take watched directly by a view (a tap on the external): the live input while one is given.
#[test]
fn a_tap_on_a_live_take_reads_the_live_input() {
    let mut plan: RtPlan = serde_json::from_str(include_str!("fixtures/live-plan.json")).unwrap();
    plan.taps = Some(serde_json::from_str(r#"[{ "view": "v", "input": "swell", "node": "mic", "port": "out", "domain": "audio", "ext": true }]"#).unwrap());
    let rec = plan.externals[0].data.clone();
    let mut g = Graph::new(plan, 128).unwrap();
    g.set_tap_buffer(Some(vec![0.0; renat_dsp::graph::tap_buffer_size(1)]), true);
    let (mut l, mut r) = (vec![0f32; 128], vec![0f32; 128]);
    g.process(&mut [&mut l[..], &mut r[..]], 128, None, 0);
    let at = renat_dsp::graph::TAP_HEADER;
    assert!((g.tap_buffer().unwrap()[at] - rec[127]).abs() < 1e-9, "tap: the recording");
    let mic: Vec<f32> = (0..128).map(|i| (0.8 * (i as f64 / 5.0).cos()) as f32).collect();
    g.set_live_input(Some(&mic));
    g.process(&mut [&mut l[..], &mut r[..]], 128, None, 0);
    assert!((g.tap_buffer().unwrap()[at] - 0.5 * mic[127] as f64).abs() < 1e-9, "tap: the live input");
}

/// A callback split in two (a swap, a repeat's wrap, an armed wait): the second part reads on in the live input;
/// a shorter input than the callback is silence after it.
#[test]
fn a_split_callback_reads_on_in_the_live_input() {
    let plan: RtPlan = serde_json::from_str(include_str!("fixtures/live-plan.json")).unwrap();
    let mut g = Graph::new(plan, 128).unwrap();
    let mic: Vec<f32> = (0..128).map(|i| (0.8 * (i as f64 / 5.0).cos()) as f32).collect();
    let (mut l, mut r) = (vec![0f32; 128], vec![0f32; 128]);
    g.set_live_input(Some(&mic));
    g.process(&mut [&mut l[..], &mut r[..]], 64, None, 0);
    g.process(&mut [&mut l[..], &mut r[..]], 64, None, 64);
    for i in 0..128 { assert!((l[i] - 0.5 * mic[i]).abs() < 1e-6, "split callback at {i}") }
    g.set_live_input(Some(&mic[..64]));
    g.process(&mut [&mut l[..], &mut r[..]], 128, None, 0);
    for i in 64..128 { assert_eq!(l[i], 0.0, "short input at {i}") }
}

/// A live motion's collisions pushed by the workspace replace the rendered ones while the live input is on
/// (test/collisions.test.ts, same numbers).
#[test]
fn pushed_live_motion_replaces_the_rendered_collisions() {
    let rendered: Vec<f64> = (0..100).map(|i| if i % 10 == 0 { 9.0 } else { 0.0 }).collect();
    let centre: Vec<f64> = (0..100).map(|i| -(i as f64) / 100.0).collect();
    let node = |id: &str| serde_json::json!({ "id": id, "kernel": "MapRange", "params": { "in_min": -100, "in_max": 100, "out_min": -100, "out_max": 100, "curve": 1, "clamp": false }, "seed": 0, "state": null, "domain": "control", "ins": ["in"], "outs": ["out"], "live": [] });
    let plan: RtPlan = serde_json::from_value(serde_json::json!({ "audio_hz": 8000, "control_hz": 100, "duration_s": 1, "loop": false,
        "nodes": [node("h"), node("c")],
        "edges": [{ "from": "pts", "fromPort": "hits", "to": "h", "toPort": "in", "delay": 0 }, { "from": "pts", "fromPort": "centre_z", "to": "c", "toPort": "in", "delay": 0 }],
        "externals": [{ "node": "pts", "port": "hits", "domain": "control", "data": rendered }, { "node": "pts", "port": "centre_z", "domain": "control", "data": centre }], "outputs": [],
        "live_motion": [{ "node": "pts", "hz": 240, "outs": ["hits", "centre_z"] }],
        "taps": [{ "view": "v", "input": "a", "node": "h", "port": "out", "domain": "control" }, { "view": "v", "input": "b", "node": "c", "port": "out", "domain": "control" }] })).unwrap();
    let mut g = Graph::new(plan, 128).unwrap();
    g.set_tap_buffer(Some(vec![0.0; renat_dsp::graph::tap_buffer_size(2)]), true);
    let at = renat_dsp::graph::TAP_HEADER;
    let (mut l, mut r) = (vec![0f32; 80], vec![0f32; 80]);
    let mic = vec![0f32; 80];
    let mut step = |g: &mut Graph, live: bool| { g.set_live_input(if live { Some(&mic[..]) } else { None }); g.process(&mut [&mut l[..], &mut r[..]], 80, None, 0); let t = g.tap_buffer().unwrap(); [(t[at] * 1e6).round() / 1e6, (t[at + 1] * 1e6).round() / 1e6] };
    assert_eq!(step(&mut g, false), [9.0, 0.0], "no live input: the rendered collisions");
    assert!(g.push_live_ext("pts", "hits", &[2.0, 0.0, 3.0]) && g.push_live_ext("pts", "centre_z", &[0.5, 0.6, 0.7]));
    assert!(!g.push_live_ext("pts", "other", &[1.0]));
    assert_eq!([step(&mut g, true), step(&mut g, true), step(&mut g, true)], [[2.0, 0.5], [0.0, 0.6], [3.0, 0.7]]);
    assert_eq!(step(&mut g, true), [0.0, -0.04], "none pushed: no collision, the rendered centre");
    assert_eq!(step(&mut g, false), [0.0, -0.05], "live input off: the rendered values again");
    // a looping piece: after the wrap nothing from the last pass, and values pushed then play from now
    let mut lp: RtPlan = serde_json::from_str(&serde_json::to_string(&g_plan_loop()).unwrap()).unwrap();
    lp.duration_s = 0.1;
    let mut gl = Graph::new(lp, 128).unwrap();
    gl.set_tap_buffer(Some(vec![0.0; renat_dsp::graph::tap_buffer_size(2)]), true);
    assert!(gl.push_live_ext("pts", "hits", &[1.0, 2.0, 3.0, 4.0, 5.0, 6.0, 7.0, 8.0, 9.0, 10.0]));
    let got: Vec<f64> = (0..10).map(|_| step(&mut gl, true)[0]).collect();
    assert_eq!(got, vec![1.0, 2.0, 3.0, 4.0, 5.0, 6.0, 7.0, 8.0, 9.0, 10.0]);
    assert_eq!(step(&mut gl, true)[0], 0.0, "after the wrap: nothing from the last pass");
    gl.push_live_ext("pts", "hits", &[42.0]);
    assert_eq!(step(&mut gl, true)[0], 42.0, "pushed after the wrap: from now");
}
fn g_plan_loop() -> serde_json::Value {
    let rendered: Vec<f64> = (0..100).map(|i| if i % 10 == 0 { 9.0 } else { 0.0 }).collect();
    let centre: Vec<f64> = (0..100).map(|i| -(i as f64) / 100.0).collect();
    let node = |id: &str| serde_json::json!({ "id": id, "kernel": "MapRange", "params": { "in_min": -100, "in_max": 100, "out_min": -100, "out_max": 100, "curve": 1, "clamp": false }, "seed": 0, "state": null, "domain": "control", "ins": ["in"], "outs": ["out"], "live": [] });
    serde_json::json!({ "audio_hz": 8000, "control_hz": 100, "duration_s": 1, "loop": true,
        "nodes": [node("h"), node("c")],
        "edges": [{ "from": "pts", "fromPort": "hits", "to": "h", "toPort": "in", "delay": 0 }, { "from": "pts", "fromPort": "centre_z", "to": "c", "toPort": "in", "delay": 0 }],
        "externals": [{ "node": "pts", "port": "hits", "domain": "control", "data": rendered }, { "node": "pts", "port": "centre_z", "domain": "control", "data": centre }], "outputs": [],
        "live_motion": [{ "node": "pts", "hz": 240, "outs": ["hits", "centre_z"] }],
        "taps": [{ "view": "v", "input": "a", "node": "h", "port": "out", "domain": "control" }, { "view": "v", "input": "b", "node": "c", "port": "out", "domain": "control" }] })
}

/// A take's time ranges while playing: its gain changes, and where `live` is off it plays its recording
/// (test/take.test.ts: the same schedule from the host's plan).
#[test]
fn a_live_takes_time_ranges_hold_while_playing() {
    let mut plan: RtPlan = serde_json::from_str(include_str!("fixtures/live-plan.json")).unwrap();
    plan.live_inputs[0].sched = Some(serde_json::from_str(r#"{ "on": { "at": [0, 192], "values": [1, 0] }, "gain": { "at": [0, 128], "values": [0.5, 0.25] } }"#).unwrap());
    let rec = plan.externals[0].data.clone();
    let mut g = Graph::new(plan, 128).unwrap();
    let mic: Vec<f32> = (0..128).map(|i| (0.8 * (i as f64 / 5.0).cos()) as f32).collect();
    let (mut l, mut r) = (vec![0f32; 128], vec![0f32; 128]);
    g.set_live_input(Some(&mic)); g.process(&mut [&mut l[..], &mut r[..]], 128, None, 0);
    for i in 0..128 { assert!((l[i] - 0.5 * mic[i]).abs() < 1e-6, "live at 0.5 at {i}") }
    g.set_live_input(Some(&mic)); g.process(&mut [&mut l[..], &mut r[..]], 128, None, 0);
    for i in 0..128 { let want = if i < 64 { 0.25 * mic[i] as f64 } else { rec[128 + i] }; assert!((l[i] as f64 - want).abs() < 1e-6, "0.25, then the recording at {i}") }
}
