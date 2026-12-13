/**
 * A photographer's stage for glass, liquids and polished forms (mesh_view 0.1.34 `environment = stage`), made as a
 * scene for PMREM the way Three.js's RoomEnvironment is (after model-viewer's EnvironmentScene): a black room with
 * two tall strip softboxes behind the form on either side and a soft box overhead. It is the "dark field" of glass
 * photography: on black, a clear form is drawn by the bright lines the strips leave along its edges and the
 * highlights the top box lays on it, which a room of grey walls (or a sky) never gives glass. The raster studio
 * reflects it; the path tracer is lit by it (trace.ts turns the PMREM into its equirect image).
 *
 * y is up here, as in RoomEnvironment; the studio turns it into the work's z-up frame, and about its own up axis by
 * the work's `sun_azimuth` (so time ranges swing the rig round the form and the highlights travel).
 */
import * as THREE from 'three/webgpu'

export class StageEnvironment extends THREE.Scene {
  constructor() {
    super()
    this.name = 'StageEnvironment'
    const box = new THREE.BoxGeometry()
    box.deleteAttribute('uv')
    // the room: near black, so the strips are the only light the glass can show
    const room = new THREE.Mesh(box, new THREE.MeshBasicMaterial({ color: new THREE.Color(0.006, 0.006, 0.007), side: THREE.BackSide }))
    room.scale.set(40, 24, 40); room.position.y = 6
    this.add(room)
    const panel = (w: number, h: number, light: number, at: THREE.Vector3, tint = new THREE.Color(1, 0.98, 0.95)) => {
      const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ color: tint.clone().multiplyScalar(light), side: THREE.DoubleSide }))
      m.position.copy(at); m.lookAt(0, at.y * 0.35, 0)
      this.add(m)
    }
    // two strips behind the form, left and right (110° round from the camera's side), tall and narrow
    for (const s of [-1, 1]) {
      const a = (s * 110 * Math.PI) / 180
      panel(1.1, 9, 9, new THREE.Vector3(Math.sin(a) * 7, 2.5, -Math.cos(a) * 7))
    }
    // a large soft box above, a little forward: the form's top and a long highlight across a floor
    panel(5, 5, 3.2, new THREE.Vector3(0, 9, 1.5))
    // a faint, warm card low in front: just enough fill that the dark side of an opaque form is not black
    panel(8, 2, 0.12, new THREE.Vector3(0, 0.5, 8), new THREE.Color(1, 0.9, 0.8))
  }
}
