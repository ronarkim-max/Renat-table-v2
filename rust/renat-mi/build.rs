//! Builds the vendored Mutable Instruments DSP — Plaits and Rings (eurorack, Emilie Gillet, MIT; commit in
//! vendor/EURORACK_COMMIT) with the parts of stmlib they use (MIT; vendor/STMLIB_COMMIT) — and the C shim, as one static
//! library. `TEST` selects the modules' desktop build (no flash, no hardware).
use std::path::Path;
fn walk(dir: &Path, out: &mut Vec<std::path::PathBuf>) {
    for e in std::fs::read_dir(dir).unwrap() {
        let p = e.unwrap().path();
        if p.is_dir() { walk(&p, out) } else if p.extension().is_some_and(|x| x == "cc") { out.push(p) }
    }
}
fn main() {
    let mut files = Vec::new();
    for d in ["vendor/plaits", "vendor/rings"] { walk(Path::new(d), &mut files) }
    for f in ["vendor/stmlib/dsp/units.cc", "vendor/stmlib/dsp/atan.cc", "vendor/stmlib/utils/random.cc"] { files.push(f.into()) }
    files.sort();
    let mut b = cc::Build::new();
    b.cpp(true).std("c++14").include("vendor").opt_level(2).debug(false).warnings(false).define("TEST", None);
    let msvc = std::env::var("CARGO_CFG_TARGET_ENV").as_deref() == Ok("msvc");
    // MSVC (the PC's engine): M_PI is behind _USE_MATH_DEFINES, and the GCC attribute stmlib writes means nothing to
    // cl — shim/msvc_compat.h, forced in, makes it an empty macro (cl's /D takes no function-like macro)
    if msvc { b.define("_USE_MATH_DEFINES", None).flag(&format!("/FI{}", Path::new(&std::env::var("CARGO_MANIFEST_DIR").unwrap()).join("shim").join("msvc_compat.h").display())).flag("/FIcstdio").flag("/FIcmath").flag("/EHsc"); } else { b.flag("-include").flag("cstdio").flag("-include").flag("cmath").flag("-fno-fast-math"); }
    for f in &files { b.file(f); }
    b.file("shim/shim.cpp");
    b.compile("renat_mi");
    println!("cargo:rerun-if-changed=shim/shim.cpp");
    println!("cargo:rerun-if-changed=shim/msvc_compat.h");
    println!("cargo:rerun-if-changed=vendor/EURORACK_COMMIT");
}
