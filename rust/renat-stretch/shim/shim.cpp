// RENAT shim over Signalsmith Stretch (MIT, Geraint Luff / Signalsmith Audio): a seeded stretcher (the same sound every
// time), two channels, C ABI for the time_lens kernel (V2-IMPL-61)
#include "signalsmith-stretch/signalsmith-stretch.h"
#include <new>

using Stretch = signalsmith::stretch::SignalsmithStretch<float>;
struct Lens { Stretch s; explicit Lens(long seed) : s(seed) {} };

extern "C" {
void* ss_new(int channels, float rate, long seed) {
  Lens* l = new (std::nothrow) Lens(seed);
  if (!l) return nullptr;
  l->s.presetDefault(channels, rate);
  return l;
}
void ss_free(void* h) { delete static_cast<Lens*>(h); }
int ss_latency(void* h) { Lens* l = static_cast<Lens*>(h); return l->s.inputLatency() + l->s.outputLatency(); }
void ss_transpose(void* h, float semis) { static_cast<Lens*>(h)->s.setTransposeSemitones(semis); }
void ss_formant(void* h, float semis) { static_cast<Lens*>(h)->s.setFormantSemitones(semis, true); }
// in: channel pointers (in_n samples each); out: channel pointers (out_n samples each): in_n / out_n is the rate
void ss_process(void* h, const float* const* in, int in_n, float* const* out, int out_n) {
  static_cast<Lens*>(h)->s.process(in, in_n, out, out_n);
}
}
