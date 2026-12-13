//! Builds the vendored Jolt Physics (jolt/Jolt, v5.3.0) and the small C shim (shim/shim.cpp) as one static library.
//! Cross-platform deterministic as Jolt's own CMake does it: JPH_CROSS_PLATFORM_DETERMINISTIC, no fused multiply-add
//! contraction (GCC/Clang -ffp-contract=off; MSVC /fp:precise), the SSE2 baseline only (no AVX/FMA paths).
use std::path::Path;

fn walk(dir: &Path, out: &mut Vec<std::path::PathBuf>) {
    for e in std::fs::read_dir(dir).unwrap() {
        let p = e.unwrap().path();
        if p.is_dir() { walk(&p, out) } else if p.extension().is_some_and(|x| x == "cpp") { out.push(p) }
    }
}

fn main() {
    let mut files = Vec::new();
    walk(Path::new("jolt/Jolt"), &mut files);
    files.sort();
    let mut b = cc::Build::new();
    b.cpp(true).std("c++17").include("jolt").opt_level(2).debug(false).warnings(false)
        .define("JPH_CROSS_PLATFORM_DETERMINISTIC", None).define("NDEBUG", None)
        .define("JPH_OBJECT_LAYER_BITS", "16");
    let msvc = std::env::var("CARGO_CFG_TARGET_ENV").as_deref() == Ok("msvc");
    if msvc { b.flag("/fp:precise").flag("/EHsc").flag("/bigobj"); } else { b.flag("-ffp-contract=off").flag("-fno-rtti").flag("-fno-exceptions").flag("-fno-fast-math"); }
    for f in &files { b.file(f); }
    b.file("shim/shim.cpp");
    b.compile("renat_jolt");
    println!("cargo:rerun-if-changed=shim/shim.cpp");
    println!("cargo:rerun-if-changed=jolt/VERSION");
}
