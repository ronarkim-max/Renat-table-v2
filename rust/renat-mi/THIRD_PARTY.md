# Third-party code in renat-mi

## Mutable Instruments Eurorack (Plaits, Rings) and stmlib — MIT

- Source: https://github.com/pichenettes/eurorack (commit in `vendor/EURORACK_COMMIT`), https://github.com/pichenettes/stmlib
  (commit in `vendor/STMLIB_COMMIT`). Copyright Emilie Gillet. Every vendored source file carries its MIT notice;
  stmlib's licence is in `vendor/stmlib/LICENSE`.
- Only the DSP code (plaits/dsp, plaits/resources, rings/dsp, rings/resources, stmlib/dsp, stmlib/utils) is included —
  no hardware designs, panel art or firmware drivers (those are under other licences in the original repositories).
- Changed: `stmlib/utils/random.h` and `random.cc` — the generator's state is `thread_local` (marked `RENAT:`);
  `plaits/dsp/fm/algorithms.h` — its declarations of explicit specializations skipped under MSVC (marked `RENAT:`;
  MSVC reads them as definitions); `plaits/resources.cc`, `rings/resources.cc` — the empty, never-read pointer tables get
  one null entry under MSVC (marked `RENAT:`; MSVC refuses empty arrays). For MSVC, `shim/msvc_compat.h` is forced into every file (GCC's __attribute__
  as an empty macro). Everything else is unchanged; our glue is `shim/shim.cpp` (per-voice random state, zeroed instances, 24-sample
  block buffering, Rings' out/aux as sum and difference).

MIT licence (as in each file): Permission is hereby granted, free of charge, to any person obtaining a copy of this
software and associated documentation files (the "Software"), to deal in the Software without restriction, including
without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the
Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions: The
above copyright notice and this permission notice shall be included in all copies or substantial portions of the
Software. THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED
TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT
OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
