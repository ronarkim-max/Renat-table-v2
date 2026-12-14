//! Renat Table V2 — realtime DSP core in Rust (port of the TypeScript realtime path).
//! `kernels`: native signal kernels. `graph`: the realtime graph. `plan`: the plan JSON the host builds.
pub mod graph;
pub mod guard;
pub mod live;
pub mod kernels;
pub mod plan;
pub mod rigid;
#[cfg(not(target_arch = "wasm32"))]
pub mod soft;
#[cfg(not(target_arch = "wasm32"))]
pub mod jworld;
pub mod foley;
pub mod grow;
pub mod spectral;
pub mod binaural;
pub mod foley_data;
#[cfg(not(target_arch = "wasm32"))]
pub mod lighten;
pub use graph::Graph;
pub use guard::OutputGuard;
pub use live::LiveGraph;
pub use plan::RtPlan;
