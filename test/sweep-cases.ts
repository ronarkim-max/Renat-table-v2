/** The primitive cases of test/rt-sweep.test.ts, shared with scripts/rust-golden.ts (the Rust port runs the same cases). */
// primitive → parameter variants worth exercising (defaults first)
export const VARIANTS: Record<string, Record<string, unknown>[]> = {
  oscillator: [{}, { shape: 'saw', bandlimit: true, freq: 5 }, { shape: 'square', freq: 7, phase: 0.3 }],
  noise: [{}, { kind: 'white' }],
  math: [{}, { op: 'div' }, { op: 'pow', b: 0.5 }],
  map_range: [{ in_min: 0, in_max: 2, out_min: -1, out_max: 3 }],
  integrator: [{ leak: 2, initial: 0.3 }],
  filter: [{ freq: 20 }, { type: 'bandpass', freq: 30, q: 3 }],
  delay: [{ delay_s: 0.013, feedback: 0.5 }],
  envelope: [{ attack_s: 0.01, decay_s: 0.05, sustain: 0.4, release_s: 0.03 }],
  shaper: [{}, { mode: 'fold', drive: 3 }],
  slew: [{ time_s: 0.02 }, { time_s: 0.05, fall_s: 0.005 }],
  to_audio: [{}],
  to_control: [{}, { mode: 'rms' }, { mode: 'peak' }],
  mix: [{ g1: 0.5, g4: -1, g8: 2, gain: 0.7 }],
  pan: [{}, { pos: -0.4, dist: 3 }],
  place: [{}, { x: -3, y: 2, z: 1, speed_ms: 50, max_dist_m: 20, glide_s: 0 }, { x: 1, y: 2, z: 0.5, room_w: 6, room_d: 9, room_h: 3, absorb: 0.4 }, { x: 2, y: -1, z: 0.3, head: 1 }, { x: 1, y: 2, room_w: 5, room_d: 7, room_h: 3, absorb: 0.5, tail: 1, max_dist_m: 30 }, { x: -1, y: -2, z: 1.5, head: 1, pinna: 1 }],
  steps: [{ values: '3 - 1.5 7 2' }],
  chance: [{ rate_hz: 9, min_gap_s: 0.03, values: '1 2 5' }, { probability: 0.6, length_s: 0.01, lo: -2, hi: 2 }],
}
export const RATES = [50, 200, 441], AUDIO = [8000, 44100], BLOCKS = [128, 100]
