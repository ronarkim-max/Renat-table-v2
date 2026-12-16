/**
 * Earlier versions of native primitives, kept so that a work pinned to an old version still opens and
 * runs exactly as before (result reproducibility) after a kernel is changed.
 *
 * Each archived version is one file `<name>@<version>.ts` holding the version's exact manifest (JSON,
 * with its module.hash) and the kernel class with its original source text (same class name, same
 * text, so the pinned source sha256 still matches; test/contract.test.ts checks both hashes). Made by
 * `node scripts/archive-primitive.ts <name>` before a kernel is edited; `scripts/lock-primitives.ts`
 * refuses to bump a version whose predecessor is not archived.
 *
 * Archived versions resolve by module hash only: the palette offers the current version, and a person
 * upgrades a node with an ordinary replaceModule edit (undoable).
 * No imports but types: this module is bundled into the AudioWorklet with the realtime graph.
 */
import type { Manifest } from '../types.ts'
import * as spectral_field_0_1_1 from './spectral_field@0.1.1.ts'
import * as take_0_1_2 from './take@0.1.2.ts'
import * as spectral_field_0_1_0 from './spectral_field@0.1.0.ts'
import * as mesh_view_0_1_43 from './mesh_view@0.1.43.ts'
import * as mesh_view_0_1_42 from './mesh_view@0.1.42.ts'
import * as mesh_view_0_1_41 from './mesh_view@0.1.41.ts'
import * as mesh_view_0_1_40 from './mesh_view@0.1.40.ts'
import * as mesh_view_0_1_39 from './mesh_view@0.1.39.ts'
import * as mesh_view_0_1_38 from './mesh_view@0.1.38.ts'
import * as mesh_view_0_1_37 from './mesh_view@0.1.37.ts'
import * as mesh_view_0_1_36 from './mesh_view@0.1.36.ts'
import * as mesh_view_0_1_35 from './mesh_view@0.1.35.ts'
import * as mesh_view_0_1_34 from './mesh_view@0.1.34.ts'
import * as mesh_view_0_1_33 from './mesh_view@0.1.33.ts'
import * as mesh_view_0_1_32 from './mesh_view@0.1.32.ts'
import * as field_mesh_0_1_3 from './field_mesh@0.1.3.ts'
import * as mesh_view_0_1_31 from './mesh_view@0.1.31.ts'
import * as mesh_view_0_1_30 from './mesh_view@0.1.30.ts'
import * as mesh_view_0_1_29 from './mesh_view@0.1.29.ts'
import * as mesh_view_0_1_28 from './mesh_view@0.1.28.ts'
import * as mesh_view_0_1_27 from './mesh_view@0.1.27.ts'
import * as mesh_view_0_1_26 from './mesh_view@0.1.26.ts'
import * as mesh_view_0_1_25 from './mesh_view@0.1.25.ts'
import * as mesh_view_0_1_24 from './mesh_view@0.1.24.ts'
import * as mesh_view_0_1_23 from './mesh_view@0.1.23.ts'
import * as mesh_view_0_1_22 from './mesh_view@0.1.22.ts'
import * as field_mesh_0_1_2 from './field_mesh@0.1.2.ts'
import * as mesh_view_0_1_21 from './mesh_view@0.1.21.ts'
import * as mesh_view_0_1_20 from './mesh_view@0.1.20.ts'
import * as mesh_view_0_1_19 from './mesh_view@0.1.19.ts'
import * as mesh_view_0_1_18 from './mesh_view@0.1.18.ts'
import * as mesh_view_0_1_17 from './mesh_view@0.1.17.ts'
import * as mesh_view_0_1_16 from './mesh_view@0.1.16.ts'
import * as mesh_view_0_1_15 from './mesh_view@0.1.15.ts'
import * as mesh_view_0_1_14 from './mesh_view@0.1.14.ts'
import * as mesh_view_0_1_13 from './mesh_view@0.1.13.ts'
import * as sweep_tube_0_1_0 from './sweep_tube@0.1.0.ts'
import * as faust_0_1_0 from './faust@0.1.0.ts'
import * as points_motion_0_1_0 from './points_motion@0.1.0.ts'
import * as mesh_view_0_1_12 from './mesh_view@0.1.12.ts'
import * as oscillator_0_1_2 from './oscillator@0.1.2.ts'
import * as take_0_1_1 from './take@0.1.1.ts'
import * as place_0_1_5 from './place@0.1.5.ts'
import * as mesh_view_0_1_11 from './mesh_view@0.1.11.ts'
import * as place_0_1_4 from './place@0.1.4.ts'
import * as place_0_1_3 from './place@0.1.3.ts'
import * as mesh_view_0_1_10 from './mesh_view@0.1.10.ts'
import * as field_mesh_0_1_1 from './field_mesh@0.1.1.ts'
import * as take_0_1_0 from './take@0.1.0.ts'
import * as field_mesh_0_1_0 from './field_mesh@0.1.0.ts'
import * as mesh_view_0_1_9 from './mesh_view@0.1.9.ts'
import * as place_0_1_2 from './place@0.1.2.ts'
import * as place_0_1_1 from './place@0.1.1.ts'
import * as mesh_view_0_1_8 from './mesh_view@0.1.8.ts'
import * as place_0_1_0 from './place@0.1.0.ts'
import * as mesh_view_0_1_7 from './mesh_view@0.1.7.ts'
import * as mesh_view_0_1_6 from './mesh_view@0.1.6.ts'
import * as mesh_view_0_1_5 from './mesh_view@0.1.5.ts'
import * as mesh_view_0_1_4 from './mesh_view@0.1.4.ts'
import * as mesh_view_0_1_3 from './mesh_view@0.1.3.ts'
import * as mesh_view_0_1_2 from './mesh_view@0.1.2.ts'
import * as mesh_view_0_1_1 from './mesh_view@0.1.1.ts'
import * as mesh_view_0_1_0 from './mesh_view@0.1.0.ts'
import * as slew_0_1_0 from './slew@0.1.0.ts'
import * as oscillator_0_1_1 from './oscillator@0.1.1.ts'
import * as steps_0_1_0 from './steps@0.1.0.ts'
import * as oscillator_0_1_0 from './oscillator@0.1.0.ts'

export interface ArchivedPrimitive {
  manifest: Manifest
  /** realtime kernel class (kernels.ts style) or batch-only Instance class (geometry, views) */
  kernel: new () => any
  /** true: an RtKernel (runs in RtGraph and, adapted, in batch); false: a batch Instance */
  realtime: boolean
  /** the exact source text whose sha256 is pinned (shared helper + class) */
  source: string
}

/** Key a realtime plan uses for an archived kernel: `<Class>@<version>` (the current one is `<Class>`). */
export const archivedKernelKey = (a: ArchivedPrimitive) => `${a.manifest.source.entrypoint.replace(/^native:/, '')}@${a.manifest.module.version}`

export const ARCHIVE: ArchivedPrimitive[] = [
  { manifest: spectral_field_0_1_1.manifest, kernel: spectral_field_0_1_1.kernel, realtime: spectral_field_0_1_1.realtime, source: spectral_field_0_1_1.source },
  { manifest: take_0_1_2.manifest, kernel: take_0_1_2.kernel, realtime: take_0_1_2.realtime, source: take_0_1_2.source },
  { manifest: spectral_field_0_1_0.manifest, kernel: spectral_field_0_1_0.kernel, realtime: spectral_field_0_1_0.realtime, source: spectral_field_0_1_0.source },
  { manifest: mesh_view_0_1_43.manifest, kernel: mesh_view_0_1_43.kernel, realtime: mesh_view_0_1_43.realtime, source: mesh_view_0_1_43.source },
  { manifest: mesh_view_0_1_42.manifest, kernel: mesh_view_0_1_42.kernel, realtime: mesh_view_0_1_42.realtime, source: mesh_view_0_1_42.source },
  { manifest: mesh_view_0_1_41.manifest, kernel: mesh_view_0_1_41.kernel, realtime: mesh_view_0_1_41.realtime, source: mesh_view_0_1_41.source },
  { manifest: mesh_view_0_1_40.manifest, kernel: mesh_view_0_1_40.kernel, realtime: mesh_view_0_1_40.realtime, source: mesh_view_0_1_40.source },
  { manifest: mesh_view_0_1_39.manifest, kernel: mesh_view_0_1_39.kernel, realtime: mesh_view_0_1_39.realtime, source: mesh_view_0_1_39.source },
  { manifest: mesh_view_0_1_38.manifest, kernel: mesh_view_0_1_38.kernel, realtime: mesh_view_0_1_38.realtime, source: mesh_view_0_1_38.source },
  { manifest: mesh_view_0_1_37.manifest, kernel: mesh_view_0_1_37.kernel, realtime: mesh_view_0_1_37.realtime, source: mesh_view_0_1_37.source },
  { manifest: mesh_view_0_1_36.manifest, kernel: mesh_view_0_1_36.kernel, realtime: mesh_view_0_1_36.realtime, source: mesh_view_0_1_36.source },
  { manifest: mesh_view_0_1_35.manifest, kernel: mesh_view_0_1_35.kernel, realtime: mesh_view_0_1_35.realtime, source: mesh_view_0_1_35.source },
  { manifest: mesh_view_0_1_34.manifest, kernel: mesh_view_0_1_34.kernel, realtime: mesh_view_0_1_34.realtime, source: mesh_view_0_1_34.source },
  { manifest: mesh_view_0_1_33.manifest, kernel: mesh_view_0_1_33.kernel, realtime: mesh_view_0_1_33.realtime, source: mesh_view_0_1_33.source },
  { manifest: mesh_view_0_1_32.manifest, kernel: mesh_view_0_1_32.kernel, realtime: mesh_view_0_1_32.realtime, source: mesh_view_0_1_32.source },
  { manifest: field_mesh_0_1_3.manifest, kernel: field_mesh_0_1_3.kernel, realtime: field_mesh_0_1_3.realtime, source: field_mesh_0_1_3.source },
  { manifest: mesh_view_0_1_31.manifest, kernel: mesh_view_0_1_31.kernel, realtime: mesh_view_0_1_31.realtime, source: mesh_view_0_1_31.source },
  { manifest: mesh_view_0_1_30.manifest, kernel: mesh_view_0_1_30.kernel, realtime: mesh_view_0_1_30.realtime, source: mesh_view_0_1_30.source },
  { manifest: mesh_view_0_1_29.manifest, kernel: mesh_view_0_1_29.kernel, realtime: mesh_view_0_1_29.realtime, source: mesh_view_0_1_29.source },
  { manifest: mesh_view_0_1_28.manifest, kernel: mesh_view_0_1_28.kernel, realtime: mesh_view_0_1_28.realtime, source: mesh_view_0_1_28.source },
  { manifest: mesh_view_0_1_27.manifest, kernel: mesh_view_0_1_27.kernel, realtime: mesh_view_0_1_27.realtime, source: mesh_view_0_1_27.source },
  { manifest: mesh_view_0_1_26.manifest, kernel: mesh_view_0_1_26.kernel, realtime: mesh_view_0_1_26.realtime, source: mesh_view_0_1_26.source },
  { manifest: mesh_view_0_1_25.manifest, kernel: mesh_view_0_1_25.kernel, realtime: mesh_view_0_1_25.realtime, source: mesh_view_0_1_25.source },
  { manifest: mesh_view_0_1_24.manifest, kernel: mesh_view_0_1_24.kernel, realtime: mesh_view_0_1_24.realtime, source: mesh_view_0_1_24.source },
  { manifest: mesh_view_0_1_23.manifest, kernel: mesh_view_0_1_23.kernel, realtime: mesh_view_0_1_23.realtime, source: mesh_view_0_1_23.source },
  { manifest: mesh_view_0_1_22.manifest, kernel: mesh_view_0_1_22.kernel, realtime: mesh_view_0_1_22.realtime, source: mesh_view_0_1_22.source },
  { manifest: field_mesh_0_1_2.manifest, kernel: field_mesh_0_1_2.kernel, realtime: field_mesh_0_1_2.realtime, source: field_mesh_0_1_2.source },
  { manifest: mesh_view_0_1_21.manifest, kernel: mesh_view_0_1_21.kernel, realtime: mesh_view_0_1_21.realtime, source: mesh_view_0_1_21.source },
  { manifest: mesh_view_0_1_20.manifest, kernel: mesh_view_0_1_20.kernel, realtime: mesh_view_0_1_20.realtime, source: mesh_view_0_1_20.source },
  { manifest: mesh_view_0_1_19.manifest, kernel: mesh_view_0_1_19.kernel, realtime: mesh_view_0_1_19.realtime, source: mesh_view_0_1_19.source },
  { manifest: mesh_view_0_1_18.manifest, kernel: mesh_view_0_1_18.kernel, realtime: mesh_view_0_1_18.realtime, source: mesh_view_0_1_18.source },
  { manifest: mesh_view_0_1_17.manifest, kernel: mesh_view_0_1_17.kernel, realtime: mesh_view_0_1_17.realtime, source: mesh_view_0_1_17.source },
  { manifest: mesh_view_0_1_16.manifest, kernel: mesh_view_0_1_16.kernel, realtime: mesh_view_0_1_16.realtime, source: mesh_view_0_1_16.source },
  { manifest: mesh_view_0_1_15.manifest, kernel: mesh_view_0_1_15.kernel, realtime: mesh_view_0_1_15.realtime, source: mesh_view_0_1_15.source },
  { manifest: mesh_view_0_1_14.manifest, kernel: mesh_view_0_1_14.kernel, realtime: mesh_view_0_1_14.realtime, source: mesh_view_0_1_14.source },
  { manifest: mesh_view_0_1_13.manifest, kernel: mesh_view_0_1_13.kernel, realtime: mesh_view_0_1_13.realtime, source: mesh_view_0_1_13.source },
  { manifest: sweep_tube_0_1_0.manifest, kernel: sweep_tube_0_1_0.kernel, realtime: sweep_tube_0_1_0.realtime, source: sweep_tube_0_1_0.source },
  { manifest: faust_0_1_0.manifest, kernel: faust_0_1_0.kernel, realtime: faust_0_1_0.realtime, source: faust_0_1_0.source },
  { manifest: points_motion_0_1_0.manifest, kernel: points_motion_0_1_0.kernel, realtime: points_motion_0_1_0.realtime, source: points_motion_0_1_0.source },
  { manifest: mesh_view_0_1_12.manifest, kernel: mesh_view_0_1_12.kernel, realtime: mesh_view_0_1_12.realtime, source: mesh_view_0_1_12.source },
  { manifest: oscillator_0_1_2.manifest, kernel: oscillator_0_1_2.kernel, realtime: oscillator_0_1_2.realtime, source: oscillator_0_1_2.source },
  { manifest: take_0_1_1.manifest, kernel: take_0_1_1.kernel, realtime: take_0_1_1.realtime, source: take_0_1_1.source },
  { manifest: place_0_1_5.manifest, kernel: place_0_1_5.kernel, realtime: place_0_1_5.realtime, source: place_0_1_5.source },
  { manifest: mesh_view_0_1_11.manifest, kernel: mesh_view_0_1_11.kernel, realtime: mesh_view_0_1_11.realtime, source: mesh_view_0_1_11.source },
  { manifest: place_0_1_4.manifest, kernel: place_0_1_4.kernel, realtime: place_0_1_4.realtime, source: place_0_1_4.source },
  { manifest: place_0_1_3.manifest, kernel: place_0_1_3.kernel, realtime: place_0_1_3.realtime, source: place_0_1_3.source },
  { manifest: mesh_view_0_1_10.manifest, kernel: mesh_view_0_1_10.kernel, realtime: mesh_view_0_1_10.realtime, source: mesh_view_0_1_10.source },
  { manifest: field_mesh_0_1_1.manifest, kernel: field_mesh_0_1_1.kernel, realtime: field_mesh_0_1_1.realtime, source: field_mesh_0_1_1.source },
  { manifest: take_0_1_0.manifest, kernel: take_0_1_0.kernel, realtime: take_0_1_0.realtime, source: take_0_1_0.source },
  { manifest: field_mesh_0_1_0.manifest, kernel: field_mesh_0_1_0.kernel, realtime: field_mesh_0_1_0.realtime, source: field_mesh_0_1_0.source },
  { manifest: mesh_view_0_1_9.manifest, kernel: mesh_view_0_1_9.kernel, realtime: mesh_view_0_1_9.realtime, source: mesh_view_0_1_9.source },
  { manifest: place_0_1_2.manifest, kernel: place_0_1_2.kernel, realtime: place_0_1_2.realtime, source: place_0_1_2.source },
  { manifest: place_0_1_1.manifest, kernel: place_0_1_1.kernel, realtime: place_0_1_1.realtime, source: place_0_1_1.source },
  { manifest: mesh_view_0_1_8.manifest, kernel: mesh_view_0_1_8.kernel, realtime: mesh_view_0_1_8.realtime, source: mesh_view_0_1_8.source },
  { manifest: place_0_1_0.manifest, kernel: place_0_1_0.kernel, realtime: place_0_1_0.realtime, source: place_0_1_0.source },
  { manifest: mesh_view_0_1_7.manifest, kernel: mesh_view_0_1_7.kernel, realtime: mesh_view_0_1_7.realtime, source: mesh_view_0_1_7.source },
  { manifest: mesh_view_0_1_6.manifest, kernel: mesh_view_0_1_6.kernel, realtime: mesh_view_0_1_6.realtime, source: mesh_view_0_1_6.source },
  { manifest: mesh_view_0_1_5.manifest, kernel: mesh_view_0_1_5.kernel, realtime: mesh_view_0_1_5.realtime, source: mesh_view_0_1_5.source },
  { manifest: mesh_view_0_1_4.manifest, kernel: mesh_view_0_1_4.kernel, realtime: mesh_view_0_1_4.realtime, source: mesh_view_0_1_4.source },
  { manifest: mesh_view_0_1_3.manifest, kernel: mesh_view_0_1_3.kernel, realtime: mesh_view_0_1_3.realtime, source: mesh_view_0_1_3.source },
  { manifest: mesh_view_0_1_2.manifest, kernel: mesh_view_0_1_2.kernel, realtime: mesh_view_0_1_2.realtime, source: mesh_view_0_1_2.source },
  { manifest: mesh_view_0_1_1.manifest, kernel: mesh_view_0_1_1.kernel, realtime: mesh_view_0_1_1.realtime, source: mesh_view_0_1_1.source },
  { manifest: mesh_view_0_1_0.manifest, kernel: mesh_view_0_1_0.kernel, realtime: mesh_view_0_1_0.realtime, source: mesh_view_0_1_0.source },
  { manifest: slew_0_1_0.manifest, kernel: slew_0_1_0.kernel, realtime: slew_0_1_0.realtime, source: slew_0_1_0.source },
  { manifest: oscillator_0_1_1.manifest, kernel: oscillator_0_1_1.kernel, realtime: oscillator_0_1_1.realtime, source: oscillator_0_1_1.source },
  { manifest: steps_0_1_0.manifest, kernel: steps_0_1_0.kernel, realtime: steps_0_1_0.realtime, source: steps_0_1_0.source },
  { manifest: oscillator_0_1_0.manifest, kernel: oscillator_0_1_0.kernel, realtime: oscillator_0_1_0.realtime, source: oscillator_0_1_0.source },
  // import * as x from './<name>@<version>.ts' and add { manifest: x.manifest, kernel: x.<Class>, realtime, source: x.source }
]

export const ARCHIVED_KERNELS: Record<string, new () => any> = {}

/** Add an archived version (the list above at load; tests add synthetic ones). */
export function registerArchived(a: ArchivedPrimitive): void {
  if (!ARCHIVE.includes(a)) ARCHIVE.push(a)
  if (a.realtime) ARCHIVED_KERNELS[archivedKernelKey(a)] = a.kernel
}
for (const a of ARCHIVE) registerArchived(a)
