/**
 * Local voice for the workspace (V2-IMPL-80): fetches the pinned sherpa-onnx WebAssembly builds (k2-fsa/sherpa-onnx
 * v2.0.4 release assets, Apache-2.0) with their models packed in, checks each archive's sha256, and keeps the files
 * the page needs in vendor/voice/ (not in git: 400 MB). Run once, by hand: the workspace never fetches anything while
 * working; without these files the voice button says they are missing and everything else works as before.
 *
 *   node scripts/fetch-voice.ts
 *
 * - listening: Silero VAD (MIT) + SenseVoice Small int8 (FunAudioLLM; FunASR model license — use, change and
 *   commercial use with attribution) — Korean, English, Chinese, Japanese, Cantonese.
 * - speaking: Supertonic 3 int8 (Supertone Inc.; code MIT, model OpenRAIL-M — use restrictions apply, commercial use
 *   allowed) — 31 languages including Korean.
 * Uses curl and tar from the system (both on Windows 10+, macOS, Linux); a proxy set in the environment applies.
 */
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const REL = 'https://github.com/k2-fsa/sherpa-onnx/releases/download/v2.0.4/'
export const VOICE = {
  asr: { url: REL + 'sherpa-onnx-wasm-2.0.4-vad-asr-sense-voice-int8-silero-vad.tar.bz2', sha256: '839728551f3f3abbe05fba8e8e47e17756648298c9ac5fb59cf0f1e740ebd37b',
         files: ['sherpa-onnx-wasm-main-vad-asr.js', 'sherpa-onnx-wasm-main-vad-asr.wasm', 'sherpa-onnx-wasm-main-vad-asr.data', 'sherpa-onnx-online-stream.js', 'sherpa-onnx-asr.js', 'sherpa-onnx-vad.js'] },
  tts: { url: REL + 'sherpa-onnx-wasm-simd-2.0.4-sherpa-onnx-supertonic-3-tts-int8-2026-05-11.tar.bz2', sha256: 'e936ed0f02fb596ba75882eedda5640252eb43058906fbdcafbd4c73d09901f3',
         files: ['sherpa-onnx-wasm-main-tts.js', 'sherpa-onnx-wasm-main-tts.wasm', 'sherpa-onnx-wasm-main-tts.data', 'sherpa-onnx-tts.js'] },
} as const

const out = new URL('../vendor/voice/', import.meta.url)
for (const [part, v] of Object.entries(VOICE)) {
  const dst = new URL(`${part}/`, out)
  if (v.files.every(f => existsSync(new URL(f, dst))) && existsSync(new URL('SHA256', dst)) && readFileSync(new URL('SHA256', dst), 'utf8').trim() === v.sha256) { console.log(`${part}: present`); continue }
  const tmp = mkdtempSync(join(tmpdir(), 'renat-voice-'))
  try {
    const arc = join(tmp, 'a.tar.bz2')
    console.log(`${part}: fetching ${v.url}`)
    execFileSync('curl', ['-sSL', '--fail', '-o', arc, v.url], { stdio: 'inherit' })
    const got = createHash('sha256').update(readFileSync(arc)).digest('hex')
    if (got !== v.sha256) throw new Error(`${part}: sha256 ${got} is not the pinned ${v.sha256}`)
    execFileSync('tar', ['-xjf', arc, '-C', tmp], { stdio: 'inherit' })
    const dir = readdirSync(tmp).find(d => d.startsWith('sherpa-onnx-wasm'))!
    mkdirSync(dst, { recursive: true })
    for (const f of v.files) cpSync(join(tmp, dir, f), new URL(f, dst))
    writeFileSync(new URL('SHA256', dst), v.sha256 + '\n')
    console.log(`${part}: ok`)
  } finally { rmSync(tmp, { recursive: true, force: true }) }
}
