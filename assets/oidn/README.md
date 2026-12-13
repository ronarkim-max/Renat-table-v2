# Open Image Denoise weights (Intel, Apache-2.0)

From https://github.com/RenderKit/oidn-weights (Git LFS), checked against the LFS object ids:
- `rt_hdr_alb_nrm.tza` sha256 e586ef2ff48d7fbb7611986405220ed8fc5c13ca79bfc40be4dc742fbf959e1a (1,841,160 bytes)
- `rt_hdr_alb_nrm_small.tza` sha256 980ea307e7825cae23ed8b1addf8de62ece84b61094795a5631ebf1c91b2e1a7 (641,480 bytes)

The path traced films (mesh_view 0.1.31) denoise with them through oidn-webgpu (MIT) and three-gpu-pathtracer's
OIDNDenoiser, guided by the tracer's albedo and normal. Served from the UI's own folder (dist/ui/oidn), never fetched.
