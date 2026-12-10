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
