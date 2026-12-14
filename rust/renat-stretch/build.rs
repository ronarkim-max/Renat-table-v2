fn main() {
    cc::Build::new().cpp(true).std("c++17").include("vendor").file("shim/shim.cpp").opt_level(3).flag_if_supported("-Wno-unused-parameter").compile("renat_stretch");
    println!("cargo:rerun-if-changed=shim/shim.cpp");
}
