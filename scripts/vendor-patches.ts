/**
 * Patches to pinned dependencies, applied when the UI is bundled (esbuild onLoad): each names the package version it
 * was written against and the exact text it replaces, and the build stops if either differs — a patch never applies
 * silently to code it was not written for. Kept small and shaped for upstream; see docs/THIRD_PARTY.md.
 */
import { readFileSync } from 'node:fs'
import type { Plugin } from 'esbuild'

type Patch = { pkg: string; version: string; file: string; why: string; edits: [find: string, replace: string][] }

export const PATCHES: Patch[] = [
  // three-gpu-pathtracer 0.0.31 (MIT, Garrett Johnson et al.): custom vertex attributes in material graphs. The BVH
  // data already packs any attribute it is told of, per vertex and interpolated at a hit; its material-graph builder
  // exposed only uv, uv1 and color (a TODO there asks for the rest). With `customAttributes` a material's
  // attribute('name') reads the hit's interpolated value, so a traced material is the raster material — RENAT's
  // surface laws read the field state r (V2-IMPL-70) without packing it into uv lanes. A geometry without the
  // attribute reads zero.
  {
    pkg: 'three-gpu-pathtracer', version: '0.0.31', file: 'src/webgpu/nodes/PathtracerBVHComputeData.js',
    why: 'pack the custom attributes a path tracer names (vec4f)',
    edits: [[
      `		} );

	}

	updateUvSampleFunction() {`,
      `		} );

		// custom attributes (patched, RENAT): packed as vec4f wherever any geometry of the scene has them
		const custom = new Set( this.customAttributes ?? [] );
		this.getRootObject().traverse( c => {

			if ( c.geometry ) for ( const key in c.geometry.attributes ) if ( custom.has( key ) ) attributes[ key ] = 'vec4f';

		} );

	}

	updateUvSampleFunction() {`,
    ]],
  },
  {
    pkg: 'three-gpu-pathtracer', version: '0.0.31', file: 'src/webgpu/WebGPUPathTracer.js',
    why: 'a customAttributes list on the path tracer, given to each BVH data it builds',
    edits: [
      [`		this.commonAttributes = [ 'normal', 'tangent' ];`,
        `		this.commonAttributes = [ 'normal', 'tangent' ];

		/**
		 * Vertex attributes (beyond position, normal, tangent, uv, uv1 and color) packed for material graphs, which
		 * read them with attribute( name ) at a hit (patched, RENAT). Set before setScene.
		 * @type {Array<string>}
		 */
		this.customAttributes = [];`],
      [`		const bvhData = new PathtracerBVHComputeData( scene, shadingModel );
		await bvhData.update();`,
        `		const bvhData = new PathtracerBVHComputeData( scene, shadingModel );
		bvhData.customAttributes = this.customAttributes;
		await bvhData.update();`],
    ],
  },
  {
    pkg: 'three-gpu-pathtracer', version: '0.0.31', file: 'src/webgpu/materialGraphs/MaterialGraphBuilder.js',
    why: "attribute( name ) in a material graph reads the hit's interpolated custom attribute",
    edits: [
      [`			getAttribute: name => attributes[ name ] ?? null,`,
        `			getAttribute: name => attributes[ name ] ?? customAttribute( this.kernelBuilder, name ),`],
      [`// the vertex tangent, or one derived from the triangle's uvs when missing`,
        `// a custom attribute packed by the bvh data (patched, RENAT): the hit's interpolated value, vec4
const customAttributeFns = new Map();
function customAttribute( kernelBuilder, name ) {

	const bvhData = kernelBuilder.getContext().bvhData;
	const packed = bvhData?.structs?.attributes?.membersLayout?.some( m => m.name === name );
	if ( ! packed || ! /^[A-Za-z_][A-Za-z0-9_]*$/.test( name ) ) return null;
	let fn = customAttributeFns.get( name );
	if ( ! fn ) {

		fn = wgslTagFn\`
	fn getGraphAttr_\${ name }() -> vec4f {

		\${ [ graphGlobals ] }
		return graphVertexData.\${ name };

	}
\`;
		customAttributeFns.set( name, fn );

	}

	return fn();

}

// the vertex tangent, or one derived from the triangle's uvs when missing`],
    ],
  },
  // @mediapipe/tasks-vision 1.4.0 (Apache-2.0): every task starts a usage logger that POSTs to Google
  // (odml.pa.googleapis.com/v1/log, with the runtime's built-in API key) every 60 s; there is no option to turn it
  // off. RENAT sends nothing out without the person's approval, so the logger keeps nothing and sends nothing.
  {
    pkg: '@mediapipe/tasks-vision', version: '1.4.0', file: 'vision_bundle.mjs',
    why: 'no usage logging to Google (no external transfer without approval)',
    edits: [
      ['this.h=setInterval(()=>{this.flush()},6e4)', 'this.h=void 0'],
      ['flush(t,e){if(this.error)e?.("net-send-failed");', 'flush(t,e){this.i=[];t?.();return;if(this.error)e?.("net-send-failed");'],
      // (and keeps no events: with no flush they would pile up for as long as the camera runs)
      ['(t=t.l).error||t.i.push(e)}', '(t=t.l).error||void 0}'],
    ],
  },
]

/** esbuild: apply PATCHES to the files they name; stop the build if a package version or a replaced text differs */
export function vendorPatches(): Plugin {
  return {
    name: 'vendor-patches',
    setup(b) {
      for (const p of PATCHES) {
        const pk = p.pkg.replace('/', '[\\\\/]')
        const re = new RegExp(`node_modules[\\\\/]${pk}[\\\\/]${p.file.replace(/[/.]/g, m => (m === '/' ? '[\\\\/]' : '\\.'))}$`)
        b.onLoad({ filter: re }, args => {
          const pj = JSON.parse(readFileSync(args.path.slice(0, args.path.search(new RegExp(`node_modules[\\\\/]${pk}[\\\\/]`))) + `node_modules/${p.pkg}/package.json`, 'utf8'))
          if (pj.version !== p.version) throw new Error(`vendor patch for ${p.pkg} ${p.version} (${p.why}) meets ${pj.version}: re-check it against the new code`)
          let src = readFileSync(args.path, 'utf8')
          for (const [find, rep] of p.edits) {
            const n = src.split(find).length - 1
            if (n !== 1) throw new Error(`vendor patch ${p.pkg}/${p.file} (${p.why}): the text to replace occurs ${n} times`)
            src = src.replace(find, () => rep)
          }
          return { contents: src, loader: 'js' }
        })
      }
    },
  }
}
