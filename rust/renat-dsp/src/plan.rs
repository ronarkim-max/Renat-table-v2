//! The realtime plan (`RtPlan` of src/core/rtgraph.ts), as the TypeScript host builds it (JSON).

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct Break { pub param: String, pub at: Vec<f64>, pub values: Vec<f64> }

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct NodePlan {
    pub id: String,
    pub kernel: String,
    #[serde(default)] pub params: Map<String, Value>,
    #[serde(default)] pub seed: f64,
    #[serde(default)] pub state: Value,
    pub domain: String,
    #[serde(default)] pub ins: Vec<String>,
    #[serde(default)] pub outs: Vec<String>,
    #[serde(default)] pub breaks: Option<Vec<Break>>,
    #[serde(default)] pub live: Option<Vec<String>>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct EdgePlan {
    pub from: String,
    #[serde(rename = "fromPort")] pub from_port: String,
    pub to: String,
    #[serde(rename = "toPort")] pub to_port: String,
    #[serde(default)] pub delay: f64,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct External { pub node: String, pub port: String, pub domain: String, pub data: Vec<f64> }

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct Output { pub node: String, pub port: String, pub channel: usize, pub gain: f64 }

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct Tap {
    pub view: String, pub input: String, pub node: String, pub port: String, pub domain: String,
    #[serde(default)] pub ext: Option<bool>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct RtPlan {
    pub audio_hz: f64,
    pub control_hz: f64,
    pub duration_s: f64,
    #[serde(rename = "loop", default)] pub looping: bool,
    pub nodes: Vec<NodePlan>,
    #[serde(default)] pub edges: Vec<EdgePlan>,
    #[serde(default)] pub externals: Vec<External>,
    #[serde(default)] pub outputs: Vec<Output>,
    #[serde(default)] pub taps: Option<Vec<Tap>>,
    /// externals that a live input replaces while one is given (a take marked live: the audience, the room)
    #[serde(default)] pub live_inputs: Vec<LiveInput>,
    /// motions a live take moves: stepped on the host while the live input is on (src/core/rtplan.ts)
    #[serde(default)] pub live_motion: Vec<LiveMotion>,
}
#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct LiveMotion { pub node: String, pub hz: f64, pub outs: Vec<String> }
#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct LiveInput { pub node: String, pub port: String, pub gain: f64 }
