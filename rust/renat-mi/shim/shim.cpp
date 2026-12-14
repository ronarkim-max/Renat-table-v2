// C shim over Mutable Instruments' Plaits (macro oscillator) and Rings (resonator), for renat-mi (Rust).
// Each call renders `n` samples at 48 kHz in blocks of at most 24 (the modules' own) — a call of any length continues
// the sound exactly where the last stopped; controls are read per block (at its first sample), the modules' own rate. Plaits gives 16-bit frames (its codec's), scaled to ±1.
#include "plaits/dsp/voice.h"
#include "rings/dsp/part.h"
#include "rings/dsp/strummer.h"
#include <cstring>
#include <new>
#include "stmlib/utils/random.h"

// stmlib's generator is one global state: each instance keeps its own (restored before it renders, kept after), so
// voices do not disturb each other whatever order they render in, and a seed gives the same sound every time
struct RngGuard { uint32_t* own; explicit RngGuard(uint32_t* o) : own(o) { stmlib::Random::Seed(*o); } ~RngGuard() { *own = stmlib::Random::state(); } };

// the modules' classes have constructors that leave members as they find them: allocate zeroed memory, so a fresh
// instance starts from the same state every time
template <class T> T* zeroed_new() { void* m = ::operator new(sizeof(T), std::nothrow); if (!m) return nullptr; memset(m, 0, sizeof(T)); return new (m) T(); }
template <class T> void zeroed_delete(T* p) { if (p) { p->~T(); ::operator delete(p); } }

extern "C" {

// Every instance runs the modules' own 24-sample blocks whatever length it is asked for: inputs gather in a block, the
// outputs of the previous block play out (24 samples, 0.5 ms, of latency). The result does not depend on how a host
// cuts the stream — the realtime plan's 128-sample blocks and a whole-piece render give the same samples, and the
// modules' block-rate detectors (Rings' onsets, Plaits' trigger) see the blocks they were tuned for.
struct Fifo { float in[7][24]; bool has[7]; float out[24], aux[24]; int pos; };
static void fifo_init(Fifo& q) { memset(&q, 0, sizeof(q)); }
struct MiPlaits { plaits::Voice voice; char ram[32768]; uint32_t rng; Fifo q; };

void* mi_plaits_new(uint32_t seed) {
  MiPlaits* p = zeroed_new<MiPlaits>();
  if (!p) return nullptr;
  p->rng = seed * 2654435761u + 1u;
  RngGuard g(&p->rng);
  stmlib::BufferAllocator a(p->ram, sizeof(p->ram));
  p->voice.Init(&a);
  fifo_init(p->q);
  return p;
}
void mi_plaits_free(void* h) { zeroed_delete(static_cast<MiPlaits*>(h)); }

// per-sample inputs (any may be null: then the constant in `k` is used): note (semitones), harmonics, timbre, morph,
// trigger (rising edge strikes, its value the velocity... Plaits reads trigger level), level (a gate/VCA, null = the
// internal envelope); k = [engine, note, harmonics, timbre, morph, decay, lpg_colour, fm_amount, timbre_amount, morph_amount]
// one 24-sample block of Plaits from the gathered inputs (index 0 note, 1 harmonics, 2 timbre, 3 morph, 4 trigger, 5 level)
static void plaits_block(MiPlaits* p, const float* k) {
  Fifo& q = p->q;
  plaits::Patch patch = {};
  patch.engine = (int)k[0];
  patch.note = q.has[0] ? q.in[0][0] : k[1];
  patch.harmonics = q.has[1] ? q.in[1][0] : k[2];
  patch.timbre = q.has[2] ? q.in[2][0] : k[3];
  patch.morph = q.has[3] ? q.in[3][0] : k[4];
  patch.decay = k[5];
  patch.lpg_colour = k[6];
  patch.frequency_modulation_amount = k[7];
  patch.timbre_modulation_amount = k[8];
  patch.morph_modulation_amount = k[9];
  plaits::Modulations mod = {};
  mod.trigger_patched = q.has[4];
  // a trigger anywhere in the block counts for the block (a one-sample pulse must not be missed)
  float t = 0.f; if (q.has[4]) for (int i = 0; i < 24; i++) t = t > q.in[4][i] ? t : q.in[4][i];
  mod.trigger = t;
  mod.level_patched = q.has[5];
  mod.level = q.has[5] ? q.in[5][0] : 0.f;
  plaits::Voice::Frame f[24];
  p->voice.Render(patch, mod, f, 24);
  for (int i = 0; i < 24; i++) { q.out[i] = f[i].out / 32768.f; q.aux[i] = f[i].aux / 32768.f; }
}

void mi_plaits_render(void* h, const float* k, const float* note, const float* harm, const float* timbre, const float* morph,
                      const float* trig, const float* level, float* out, float* aux, int n) {
  MiPlaits* p = static_cast<MiPlaits*>(h);
  RngGuard g(&p->rng);
  Fifo& q = p->q;
  const float* ins[6] = {note, harm, timbre, morph, trig, level};
  for (int j = 0; j < 6; j++) q.has[j] = ins[j] != nullptr;
  for (int i = 0; i < n; i++) {
    for (int j = 0; j < 6; j++) q.in[j][q.pos] = ins[j] ? ins[j][i] : 0.f;
    out[i] = q.out[q.pos]; aux[i] = q.aux[q.pos];
    if (++q.pos == 24) { q.pos = 0; plaits_block(p, k); }
  }
}

struct MiRings { rings::Part part; rings::Strummer strummer; uint16_t reverb[32768]; uint32_t rng; Fifo q; };

void* mi_rings_new(int polyphony, int model, uint32_t seed) {
  MiRings* r = zeroed_new<MiRings>();
  if (!r) return nullptr;
  r->rng = seed * 2654435761u + 7u;
  RngGuard g(&r->rng);
  memset(r->reverb, 0, sizeof(r->reverb));
  fifo_init(r->q);
  r->part.Init(r->reverb);
  r->strummer.Init(0.01f, 48000.f / 24);
  r->part.set_polyphony(polyphony);
  r->part.set_model((rings::ResonatorModel)model);
  return r;
}
void mi_rings_free(void* h) { zeroed_delete(static_cast<MiRings*>(h)); }

// one 24-sample block of Rings (index 0 in, 1 strum, 2 note, 3 structure, 4 brightness, 5 damping, 6 position).
// Rings sends odd voices (or, with one voice, one set of harmonics) to one output and even ones to the other; here
// out = their sum, the whole sound, and aux = their difference, its side: out ± aux is a stereo pair.
static void rings_block(MiRings* r, const float* k) {
  Fifo& q = r->q;
  rings::Patch patch;
  patch.structure = q.has[3] ? q.in[3][0] : k[1];
  patch.brightness = q.has[4] ? q.in[4][0] : k[2];
  patch.damping = q.has[5] ? q.in[5][0] : k[3];
  patch.position = q.has[6] ? q.in[6][0] : k[4];
  rings::PerformanceState ps = {};
  ps.tonic = k[0];
  ps.note = q.has[2] ? q.in[2][0] : 0.f;
  ps.fm = 0.f;
  ps.chord = (int32_t)k[5];
  ps.internal_exciter = !q.has[0];
  ps.internal_strum = !q.has[1] && q.has[0];
  ps.internal_note = !q.has[2];
  float s = 0.f; if (q.has[1]) for (int i = 0; i < 24; i++) s = s > q.in[1][i] ? s : q.in[1][i];
  ps.strum = s > 0.5f;
  float inb[24], o[24], a[24];
  for (int i = 0; i < 24; i++) inb[i] = q.has[0] ? q.in[0][i] : 0.f;
  r->strummer.Process(q.has[0] ? inb : nullptr, 24, &ps);
  r->part.Process(ps, patch, inb, o, a, 24);
  for (int i = 0; i < 24; i++) { q.out[i] = o[i] + a[i]; q.aux[i] = o[i] - a[i]; }
}

// in: excitation (null = the internal exciter, struck by `strum`); strum: rising edges strike; note: semitones above the
// tonic; k = [tonic, structure, brightness, damping, position, chord]
void mi_rings_process(void* h, const float* k, const float* in, const float* strum, const float* note, const float* structure,
                      const float* brightness, const float* damping, const float* position, float* out, float* aux, int n) {
  MiRings* r = static_cast<MiRings*>(h);
  RngGuard g(&r->rng);
  Fifo& q = r->q;
  const float* ins[7] = {in, strum, note, structure, brightness, damping, position};
  for (int j = 0; j < 7; j++) q.has[j] = ins[j] != nullptr;
  for (int i = 0; i < n; i++) {
    for (int j = 0; j < 7; j++) q.in[j][q.pos] = ins[j] ? ins[j][i] : 0.f;
    out[i] = q.out[q.pos]; aux[i] = q.aux[q.pos];
    if (++q.pos == 24) { q.pos = 0; rings_block(r, k); }
  }
}

}
