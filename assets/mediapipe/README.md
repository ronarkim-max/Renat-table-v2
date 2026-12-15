# MediaPipe Hand Landmarker model (Google, Apache-2.0)

`hand_landmarker.task` — float16, version 1, from
https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task
(downloaded 2026-12-16 on the project PC; this host cannot reach it).
- sha256 fbc2a30080c3c557093b5ddfc334698132eb341044ccee322ccf8bcf3607cde1 (7,819,105 bytes); a bundle of
  hand_detector.tflite and hand_landmarks_detector.tflite. The UI build refuses another file.
- Licence: Apache License 2.0 (the model card, "Hand Tracking (Lite/Full) with Fairness", Oct 2021). Its stated
  scope: research and entertainment; surveillance and identity recognition are out of scope and not enabled.
  RENAT uses it for a person's own hands as an instrument, on their own computer; no image is kept or sent.
- Runtime: @mediapipe/tasks-vision 1.4.0 (npm, Apache-2.0), its WASM served with the page. Its built-in usage
  logging to Google is switched off at bundle time (scripts/vendor-patches.ts).
