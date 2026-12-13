// A small C interface to Jolt Physics soft bodies for Renat Table (renat-jolt/src/lib.rs).
// One world per run: static planes and triangle meshes (the work's solid), soft bodies (a mesh's vertices joined by
// edge, shear and bend constraints, with optional pressure), a single-threaded step (the same order every time).
#include <Jolt/Jolt.h>
#include <Jolt/RegisterTypes.h>
#include <Jolt/Core/Factory.h>
#include <Jolt/Core/TempAllocator.h>
#include <Jolt/Core/JobSystemSingleThreaded.h>
#include <Jolt/Physics/PhysicsSettings.h>
#include <Jolt/Physics/PhysicsSystem.h>
#include <Jolt/Physics/Body/BodyCreationSettings.h>
#include <Jolt/Physics/Body/BodyLock.h>
#include <Jolt/Physics/Collision/Shape/PlaneShape.h>
#include <Jolt/Physics/Collision/Shape/MeshShape.h>
#include <Jolt/Physics/SoftBody/SoftBodyCreationSettings.h>
#include <Jolt/Physics/SoftBody/SoftBodySharedSettings.h>
#include <Jolt/Physics/SoftBody/SoftBodyMotionProperties.h>
#include <Jolt/Physics/SoftBody/SoftBodyContactListener.h>
#include <Jolt/Physics/SoftBody/SoftBodyManifold.h>
#include <cstdint>
#include <vector>
#include <algorithm>
#include <mutex>

using namespace JPH;

namespace {
namespace Layers { constexpr ObjectLayer STILL = 0; constexpr ObjectLayer MOVING = 1; constexpr uint COUNT = 2; }
namespace BPLayers { constexpr BroadPhaseLayer STILL(0); constexpr BroadPhaseLayer MOVING(1); constexpr uint COUNT = 2; }

class BPInterface final : public BroadPhaseLayerInterface {
public:
  uint GetNumBroadPhaseLayers() const override { return BPLayers::COUNT; }
  BroadPhaseLayer GetBroadPhaseLayer(ObjectLayer l) const override { return l == Layers::STILL ? BPLayers::STILL : BPLayers::MOVING; }
};
class ObjVsBP final : public ObjectVsBroadPhaseLayerFilter {
public:
  bool ShouldCollide(ObjectLayer l, BroadPhaseLayer b) const override { return l == Layers::MOVING || b == BPLayers::MOVING; }
};
class ObjPair final : public ObjectLayerPairFilter {
public:
  bool ShouldCollide(ObjectLayer a, ObjectLayer b) const override { return a == Layers::MOVING || b == Layers::MOVING; }
};

struct World;
// Jolt clears each vertex's contact flag at the end of its update and reports contacts here, during it
class Touch final : public SoftBodyContactListener {
public:
  World *w = nullptr;
  void OnSoftBodyContactAdded(const Body &inSoftBody, const SoftBodyManifold &inManifold) override;
};

struct World {
  BPInterface bp; ObjVsBP ovb; ObjPair op; Touch touch;
  PhysicsSystem sys;
  TempAllocatorImpl temp { 32 * 1024 * 1024 };
  JobSystemSingleThreaded jobs { cMaxPhysicsJobs };
  std::vector<BodyID> soft;
  std::vector<std::vector<uint8_t>> contact; // per soft body: had a contact last step, per vertex
  std::vector<std::vector<uint8_t>> now;     // touching during this step
};

void Touch::OnSoftBodyContactAdded(const Body &inSoftBody, const SoftBodyManifold &inManifold) {
  for (size_t k = 0; k < w->soft.size(); k++) if (w->soft[k] == inSoftBody.GetID()) {
    const auto &vs = inManifold.GetVertices();
    for (size_t i = 0; i < vs.size() && i < w->now[k].size(); i++) if (inManifold.HasContact(vs[i])) w->now[k][i] = 1;
  }
}

std::once_flag g_once;
}

extern "C" {

// Jolt's registry and allocator are global: set up once, whichever thread comes first (tests run in parallel; a
// second set-up raced the first and crashed)
void rj_init() {
  std::call_once(g_once, [] { RegisterDefaultAllocator(); Factory::sInstance = new Factory(); RegisterTypes(); });
}

void *rj_world_new() {
  rj_init();
  World *w = new World();
  w->sys.Init(1024, 0, 4096, 4096, w->bp, w->ovb, w->op);
  w->touch.w = w; w->sys.SetSoftBodyContactListener(&w->touch);
  w->sys.SetGravity(Vec3::sZero()); // the work's own force field is the only force (renat-jolt adds it per vertex)
  return w;
}

void rj_world_free(void *wp) { delete static_cast<World *>(wp); }

/// A still half-space: points p with dot(n, p) + d < 0 are inside (n need not be unit).
int rj_add_plane(void *wp, float nx, float ny, float nz, float d, float friction, float restitution) {
  World *w = static_cast<World *>(wp);
  Vec3 n(nx, ny, nz); float l = n.Length(); if (l <= 0) return -1;
  PlaneShapeSettings ps(Plane(n / l, d / l), nullptr, 1000.0f);
  auto r = ps.Create(); if (r.HasError()) return -1;
  BodyCreationSettings bs(r.Get(), RVec3::sZero(), Quat::sIdentity(), EMotionType::Static, Layers::STILL);
  bs.mFriction = friction; bs.mRestitution = restitution;
  return w->sys.GetBodyInterface().CreateAndAddBody(bs, EActivation::DontActivate).IsInvalid() ? -1 : 0;
}

/// A still triangle mesh (the solid's surface).
int rj_add_mesh(void *wp, const float *v, uint32_t nv, const uint32_t *t, uint32_t nt, float friction, float restitution) {
  World *w = static_cast<World *>(wp);
  VertexList vl; vl.reserve(nv);
  for (uint32_t i = 0; i < nv; i++) vl.push_back(Float3(v[3 * i], v[3 * i + 1], v[3 * i + 2]));
  IndexedTriangleList tl; tl.reserve(nt);
  for (uint32_t i = 0; i < nt; i++) { uint32 a = t[3 * i], b = t[3 * i + 1], c = t[3 * i + 2]; if (a != b && b != c && a != c) tl.push_back(IndexedTriangle(a, b, c, 0)); }
  MeshShapeSettings ms(vl, tl);
  auto r = ms.Create(); if (r.HasError()) return -1;
  BodyCreationSettings bs(r.Get(), RVec3::sZero(), Quat::sIdentity(), EMotionType::Static, Layers::STILL);
  bs.mFriction = friction; bs.mRestitution = restitution;
  return w->sys.GetBodyInterface().CreateAndAddBody(bs, EActivation::DontActivate).IsInvalid() ? -1 : 0;
}

/// A soft body from a mesh: inv_mass per vertex (0 = held where it is), compliance of edges, shear and bend
/// (0 = stiff), pressure (0 = none: cloth; > 0: an inflated closed surface). Returns its index, or -1.
int rj_add_soft(void *wp, const float *v, uint32_t nv, const uint32_t *t, uint32_t nt, const float *inv_mass,
                float compliance, float shear, float bend, float pressure, uint32_t iterations, float damping,
                float friction, float restitution) {
  World *w = static_cast<World *>(wp);
  Ref<SoftBodySharedSettings> s = new SoftBodySharedSettings;
  s->mVertices.reserve(nv);
  for (uint32_t i = 0; i < nv; i++) s->mVertices.push_back(SoftBodySharedSettings::Vertex(Float3(v[3 * i], v[3 * i + 1], v[3 * i + 2]), Float3(0, 0, 0), inv_mass[i]));
  for (uint32_t i = 0; i < nt; i++) { SoftBodySharedSettings::Face f(t[3 * i], t[3 * i + 1], t[3 * i + 2]); if (!f.IsDegenerate()) s->AddFace(f); }
  SoftBodySharedSettings::VertexAttributes a(compliance, shear, bend);
  s->CreateConstraints(&a, 1, SoftBodySharedSettings::EBendType::Dihedral);
  if (pressure > 0) s->CalculateVolumeConstraintVolumes();
  s->Optimize();
  SoftBodyCreationSettings cs(s, RVec3::sZero(), Quat::sIdentity(), Layers::MOVING);
  cs.mNumIterations = iterations; cs.mLinearDamping = damping; cs.mFriction = friction; cs.mRestitution = restitution;
  cs.mPressure = pressure; cs.mGravityFactor = 0; cs.mAllowSleeping = false;
  BodyID id = w->sys.GetBodyInterface().CreateAndAddSoftBody(cs, EActivation::Activate);
  if (id.IsInvalid()) return -1;
  w->soft.push_back(id);
  w->contact.emplace_back(nv, 0); w->now.emplace_back(nv, 0);
  return int(w->soft.size() - 1);
}

/// The vertex order inside Jolt after Optimize() is the order given (Optimize reorders constraints, not vertices).
static SoftBodyMotionProperties *props(Body &b) { return static_cast<SoftBodyMotionProperties *>(b.GetMotionProperties()); }

/// Add accel·dt to every free vertex's velocity (accel: 3 floats per vertex, world space).
void rj_push(void *wp, int k, const float *accel, float dt) {
  World *w = static_cast<World *>(wp);
  BodyLockWrite lock(w->sys.GetBodyLockInterface(), w->soft[k]);
  if (!lock.Succeeded()) return;
  auto &vs = props(lock.GetBody())->GetVertices();
  for (size_t i = 0; i < vs.size(); i++) if (vs[i].mInvMass > 0) vs[i].mVelocity += Vec3(accel[3 * i], accel[3 * i + 1], accel[3 * i + 2]) * dt;
}

/// Positions and velocities, world space, 3 floats each per vertex.
void rj_read(void *wp, int k, float *pos, float *vel) {
  World *w = static_cast<World *>(wp);
  BodyLockRead lock(w->sys.GetBodyLockInterface(), w->soft[k]);
  if (!lock.Succeeded()) return;
  const Body &b = lock.GetBody();
  RVec3 c = b.GetCenterOfMassPosition();
  Mat44 r = Mat44::sRotation(b.GetRotation());
  const auto &vs = static_cast<const SoftBodyMotionProperties *>(b.GetMotionProperties())->GetVertices();
  for (size_t i = 0; i < vs.size(); i++) {
    Vec3 p = Vec3(c) + r.Multiply3x3(vs[i].mPosition), u = r.Multiply3x3(vs[i].mVelocity);
    pos[3 * i] = p.GetX(); pos[3 * i + 1] = p.GetY(); pos[3 * i + 2] = p.GetZ();
    if (vel) { vel[3 * i] = u.GetX(); vel[3 * i + 1] = u.GetY(); vel[3 * i + 2] = u.GetZ(); }
  }
}

/// One step. Returns the new contacts of this step (vertices touching that did not before); *impact = the largest
/// speed at which one of them came in (before the step).
uint32_t rj_step(void *wp, float dt, int substeps, float *impact) {
  World *w = static_cast<World *>(wp);
  std::vector<std::vector<float>> before(w->soft.size());
  for (size_t k = 0; k < w->soft.size(); k++) {
    BodyLockRead lock(w->sys.GetBodyLockInterface(), w->soft[k]);
    if (!lock.Succeeded()) continue;
    const auto &vs = static_cast<const SoftBodyMotionProperties *>(lock.GetBody().GetMotionProperties())->GetVertices();
    before[k].resize(vs.size());
    for (size_t i = 0; i < vs.size(); i++) before[k][i] = vs[i].mVelocity.Length();
  }
  for (auto &n : w->now) std::fill(n.begin(), n.end(), 0);
  w->sys.Update(dt, substeps, &w->temp, &w->jobs);
  uint32_t hits = 0; float most = 0;
  for (size_t k = 0; k < w->soft.size(); k++) {
    BodyLockRead lock(w->sys.GetBodyLockInterface(), w->soft[k]);
    if (!lock.Succeeded()) continue;
    const auto &vs = static_cast<const SoftBodyMotionProperties *>(lock.GetBody().GetMotionProperties())->GetVertices();
    for (size_t i = 0; i < vs.size(); i++) {
      uint8_t now = w->now[k][i];
      // a touch counts when it comes in at 5 cm/s or more (cloth resting on stone chatters at a few mm/s)
      if (now && !w->contact[k][i] && before[k][i] >= 0.05f) { hits++; if (before[k][i] > most) most = before[k][i]; }
      w->contact[k][i] = now;
    }
  }
  if (impact) *impact = most;
  return hits;
}

}
