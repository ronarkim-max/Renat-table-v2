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
    /// compiled Faust programs by key (rtgraph.ts RtPlan.faust)
    #[serde(default, skip_serializing_if = "Option::is_none")] pub faust: Option<serde_json::Value>,
    /// what will not sound and why (rtgraph.ts RtPlan.problems)
    #[serde(default)] pub problems: Vec<Problem>,
}
#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct Problem { pub node: String, pub message: String }
#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct LiveMotion { pub node: String, pub hz: f64, pub outs: Vec<String> }
#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct LiveInput { pub node: String, pub port: String, pub gain: f64, #[serde(default)] pub sched: Option<LiveSched> }
/// Where a take's time ranges change its gain or switch its live input off and on (audio samples of the timeline).
#[derive(Clone, Debug, Default, Deserialize, Serialize)]
pub struct LiveSched { #[serde(default)] pub gain: Option<Steps>, #[serde(default)] pub on: Option<Steps> }
#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct Steps { pub at: Vec<f64>, pub values: Vec<f64> }
impl Steps {
    pub fn at_sample(&self, q: f64) -> f64 {
        if self.at.is_empty() || q < self.at[0] { return self.values.first().copied().unwrap_or(0.0) }
        let k = self.at.partition_point(|a| *a <= q);
        // (a plan whose lists differ in length: the last value there is, never a panic in the audio callback)
        self.values.get(k - 1).or(self.values.last()).copied().unwrap_or(0.0)
    }
}
impl LiveInput {
    /// The live input's gain at timeline sample q, or None where the take plays its recording (rtgraph.ts liveGainAt).
    pub fn gain_at(&self, q: f64) -> Option<f64> {
        let Some(s) = &self.sched else { return Some(self.gain) };
        if s.on.as_ref().is_some_and(|o| o.at_sample(q) < 0.5) { return None }
        Some(s.gain.as_ref().map_or(self.gain, |g| g.at_sample(q)))
    }
}
