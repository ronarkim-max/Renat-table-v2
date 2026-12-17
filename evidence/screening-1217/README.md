# Screening and motion reuse · 2026-12-17

Base 6508224 (claude/v2-p0-03). Independent branch. The two silent Act studies are editable sources. Open in an empty work via the Act editor. No external models, fonts or packages added. The library cover reuses the repository's Lumen Drift still. The screenshots below are from the running app.

![Orris](RENAT-Orris.png)
![Nacre](RENAT-Nacre.png)
[390 × 844 preview](RENAT-Orris-mobile.png)

The default stage keeps the playhead accessible. Edit reveals control data and graph tools. Click the time, enter seconds, press Enter. + adds a local mark. Marks expire with the tab. Previous/next step uses the work clock. Impact jumps reuse world-events (up to 96). Reject stale results. The impact list is not a complete event log.

Manual checks in Chromium at 1440 × 900 and 390 × 844. Placed 1.38, 4.75 and 8.42 second marks, switched modes, returned to 1.38. On rain, 96 buttons, first jump displayed 0.24 s. A first ring study accepted by lowering failed at runtime on vec2. Orris embeds the same cross section in vec3 with zero depth. Portrait framing clipped the form until the canvas was limited by width. Studio previews show tessellation and specular noise. No claim of final export or professional quality.

TypeScript noEmit passed. Selected tests 13 (motion) + 7 (home, tokens and i18n). Offline preview build used system fonts and omitted the MCP Apps SDK copy because pretendard and @modelcontextprotocol/ext-apps were unavailable locally. Full packaging, MCP integration, audio hardware and full regression not verified.

## CPU experiment

Windows, Rust release, RENAT_MOTION_THREADS=1. Run node scripts/bench-motion-read.ts <new-dir> 48 6 on base with the benchmark copied in, then on this branch. Repeat with 86 7. paired.json contains [base, changed] pairs, five small and two larger. All 28 paired rows agree on tint and all seven output digests. Read timings include rendering, poses, field and events, not display latency.

|48 cells · 6 s, median|base|changed|
|---|---:|---:|
|first ms|645.246|654.370|
|lighting ms|236.188|49.313|
|physics edit ms|535.425|411.323|
|restore ms|30.324|35.164|
|last Node peak KiB|338508|275740|

86 cells, lighting 1095.876 / 1140.998 ms to 49.317 / 52.242 ms. Limited repeats. Node peak excludes the engine. Hashing and copying are not free. Cold and restore medians regressed. Reuse is bounded by entry count and numeric payload budget, not a process memory guarantee. Stress fixture only, membrane instability precludes inferring visual quality from equal hashes. No neural change.
