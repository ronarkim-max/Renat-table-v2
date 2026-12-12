//! The workspace's fixed shaders (src/ui/gpu.ts: the ones written whole, without `${…}`) are valid WGSL for
//! naga, the shader compiler wgpu uses. A WGSL error there shows nowhere but the browser's console (a pass that
//! silently does nothing), so it is caught here.
#[test]
fn workspace_fixed_shaders_validate() {
    let src = std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/../../src/ui/gpu.ts")).unwrap();
    let mut found = 0;
    for (i, part) in src.split("/* wgsl */ `").enumerate().skip(1) {
        let body = &part[..part.find('`').unwrap()];
        if body.contains("${") { continue }
        found += 1;
        let m = naga::front::wgsl::parse_str(body).unwrap_or_else(|e| panic!("shader {i} does not parse:\n{}", e.emit_to_string(body)));
        naga::valid::Validator::new(naga::valid::ValidationFlags::all(), naga::valid::Capabilities::all()).validate(&m).unwrap_or_else(|e| panic!("shader {i} invalid: {e:?}\n{body}"));
    }
    assert!(found >= 2, "the pose and normals shaders were found");
}
