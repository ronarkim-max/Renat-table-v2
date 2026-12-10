//! A captured state is data from a file or an agent: positions outside their buffers are not taken (the node
//! starts fresh, as TypeScript does: src/core/contract.ts `restorable`) and nothing indexes out of bounds
//! (independent review 2026-12-10, F5). Steps 0.1.0 past a shorter list gives NaN, as TypeScript, not a panic.
use renat_dsp::kernels::make;
use serde_json::{json, Map, Value};

fn obj(v: Value) -> Map<String, Value> { v.as_object().unwrap().clone() }
fn run(k: &mut Box<dyn renat_dsp::kernels::Kernel>, n: usize, outs: usize) -> Vec<Vec<f64>> {
    let x: Vec<f64> = (0..n).map(|i| (i as f64 / 7.0).sin()).collect();
    let mut o: Vec<Vec<f64>> = vec![vec![0.0; n]; outs];
    let ins = [Some(&x[..]), None, None, None];
    let mut refs: Vec<&mut [f64]> = o.iter_mut().map(|v| &mut v[..]).collect();
    k.process(&ins, &[n, 0, 0, 0], &mut refs, n);
    o
}

#[test]
fn bad_positions_are_not_taken() {
    let rate = 8000.0;
    let dp = obj(json!({ "delay_s": 0.01, "max_delay_s": 0.05, "feedback": 0.3, "mix": 0.5 }));
    let fresh = run(&mut make("Delay", &dp, 0.0, rate, None).unwrap(), 256, 1);
    let len = { let k = make("Delay", &dp, 0.0, rate, None).unwrap(); k.fields()["buf"].as_array().unwrap().len() };
    for w in [json!(99920), json!(-1), json!(1.5), json!(len), json!("x")] {
        let mut k = make("Delay", &dp, 0.0, rate, None).unwrap();
        k.restore(&json!({ "w": w, "buf": vec![0.25; len] }));
        assert_eq!(run(&mut k, 256, 1), fresh, "Delay w {w}");
        let mut k = make("Delay", &dp, 0.0, rate, None).unwrap();
        k.set_fields(&obj(json!({ "w": w, "buf": vec![0.25; len] })));
        assert_eq!(run(&mut k, 256, 1), fresh, "Delay set_fields w {w}");
    }
    let pp = obj(json!({ "x": 1.0, "y": 2.0, "z": 0.0, "glide_s": 0.0, "speed_ms": 343.0, "max_dist_m": 10.0, "room_w": 4.0, "room_d": 5.0, "room_h": 3.0, "absorb": 0.4, "head": 0.0, "tail": 1.0 }));
    let fresh = run(&mut make("Place", &pp, 0.0, rate, None).unwrap(), 256, 2);
    let f = make("Place", &pp, 0.0, rate, None).unwrap().fields();
    for (w, fw) in [(json!(1e9), f["fw"].clone()), (f["w"].clone(), json!([0, 0, 0, 0, 0, 0, 0, 100000])), (f["w"].clone(), json!([0, 0]))] {
        let mut s = f.clone(); s.insert("w".into(), w.clone()); s.insert("fw".into(), fw.clone());
        let mut k = make("Place", &pp, 0.0, rate, None).unwrap();
        k.restore(&Value::Object(s));
        assert_eq!(run(&mut k, 256, 2), fresh, "Place w {w} fw {fw}");
    }
    // steps 0.1.0 with a position past its list: NaN, no panic
    let sp = obj(json!({ "values": [1.0, 2.0, 3.0], "gates": [1, 1, 1] }));
    let mut k = make("Steps@0.1.0", &sp, 0.0, 200.0, None).unwrap();
    k.restore(&json!({ "idx": 7, "prev": 0, "prevR": 0 }));
    let o = run(&mut k, 8, 2);
    assert!(o[0][0].is_nan());
}
