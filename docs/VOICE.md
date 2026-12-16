# Local voice (V2-IMPL-80)

Talking with the agent runs on this machine only. The workspace fetches nothing while working; the voice files are
fetched once, by hand, with `node scripts/fetch-voice.ts` (pinned archives, sha256 checked) into `vendor/voice/`
(not in git, ~400 MB). Without them the 말로 button says the files are missing; everything else works as before.

| Part | What | Source | Licence |
|---|---|---|---|
| runtime | sherpa-onnx WebAssembly builds v2.0.4 (VAD + offline ASR; TTS) | github.com/k2-fsa/sherpa-onnx release assets | Apache-2.0 |
| speech start | Silero VAD | github.com/snakers4/silero-vad (packed in the ASR build) | MIT |
| listening | SenseVoice Small, int8 (ko, en, zh, ja, yue) | FunAudioLLM/SenseVoice, converted by k2-fsa | FunASR model licence: use, modification and commercial use with attribution |
| speaking | Supertonic 3, int8 (31 languages incl. Korean, 10 voices) | Supertone Inc., converted by k2-fsa | code MIT; model OpenRAIL-M (use restrictions apply; commercial use allowed) |

Archives: `sherpa-onnx-wasm-2.0.4-vad-asr-sense-voice-int8-silero-vad.tar.bz2` sha256 8397285…bd37b;
`sherpa-onnx-wasm-simd-2.0.4-sherpa-onnx-supertonic-3-tts-int8-2026-05-11.tar.bz2` sha256 e936ed0…901f3.
Attribution (also in the 말로 button's tooltip): "Speech recognition: SenseVoice (FunAudioLLM). Speech:
Supertonic 3 (Supertone Inc.). Runtime: sherpa-onnx (k2-fsa)."
