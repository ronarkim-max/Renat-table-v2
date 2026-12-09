//! Renat Table V2 — realtime DSP core in Rust (port of the TypeScript realtime path).
//! `kernels`: native signal kernels. `graph`: the realtime graph. `plan`: the plan JSON the host builds.
pub mod graph;
pub mod kernels;
pub mod plan;
pub use graph::Graph;
pub use plan::RtPlan;
