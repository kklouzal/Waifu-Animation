# Validation

## Package Gates

Run these from this repository root, shown as `<waifu-animation-repo>`:

```bash
npm run check
npm test
npm run build
```

`npm run ci` is the full gate: type checks for `src`, tests and benchmarks, the test suite, build, the shipped-runtime audit, `npm run quality` (ESLint, `npm run lint:rust`, Prettier, knip, publint, npm audit, c8 coverage thresholds, madge cycles) and a pack dry run.

### Static analysis

- ESLint uses `recommendedTypeChecked` plus `consistent-type-imports` and `array-type`. The other `strictTypeChecked`/`stylisticTypeChecked` rules were evaluated and declined: `no-non-null-assertion` (indexed reads under `noUncheckedIndexedAccess` are bounds-proved in hot loops; runtime checks would add work), `no-unnecessary-condition`, `no-unnecessary-type-conversion` and `no-unnecessary-boolean-literal-compare` (they flag deliberate validation of boundary data — snapshots, configs, decoded clips, host feature detection — whose runtime values can be wider than their static types), `prefer-nullish-coalescing` and `prefer-optional-chain` (their rewrites change results for `null` or falsy inputs), `prefer-for-of` (hot sampling loops; no measured gain), `class-literal-property-style` (would move a prototype getter to an own property), `restrict-template-expressions` (numbers in diagnostic messages are intended), and the purely stylistic `consistent-type-definitions`, `no-confusing-void-expression`, `non-nullable-type-assertion-style` and `prefer-includes`.
- `tsc` runs with `strict`, `noUnusedLocals`, `noUnusedParameters`, `noUncheckedIndexedAccess` and `exactOptionalPropertyTypes` for `src`, tests and benchmarks.
- `npm run lint:rust` runs `cargo fmt --check` and `cargo clippy` with warnings denied for the scalar and SIMD WASM builds and the host unit tests. Pedantic clippy casts were reviewed: the `i32`→`u32` and `u32`→`i32` joint-index casts are guarded by sign and `MAX_JOINTS` checks before use, `usize`→`u32` casts are lossless on `wasm32` and index fixed small arrays on the host, and `sanitize_index` checks range before its `f32`→`u32` cast.
- Duplicate-code scans use `npx jscpd --min-tokens 70 --format typescript --max-lines 100000 --max-size 10mb src` (the size flags stop jscpd from skipping the larger modules).

Current coverage includes:

- finite transform and clip validation, including duplicate resolved target-channel rejection;
- VRM humanoid identifier and hierarchy validation for skeleton joints, humanoid maps, raw skeleton traversal/build caps, and clip `humanBone` tracks;
- quaternion sanitization and shortest-path retargeting, including normalized `sourceRestQuaternion` metadata, binary source-rest roundtrips, malformed source-rest encode rejection, and rotation sample quaternion validation;
- malformed binary payload rejection, including invalid target kinds, malformed optional metadata presence flags, and misaligned float tables;
- manifest metadata hardening, including malformed runtime JSON status/root-motion policy/provenance rejection, structural unusable-clip filtering, asset-report classification of structural rejects, and rejected-report surfacing;
- local clip sampling;
- local-to-model pose conversion;
- Ozz-style attachment transform composition from joint model matrices plus offsets, including target resolution, pre-resolved attachment bindings, batch bound evaluation, offset sanitization/rejection, and invalid input handling;
- weighted pose blending with masks;
- runtime layer evaluation, explicit override-layer root-motion collection, subtractive additive runtime weights, opt-in evaluation diagnostics, and override crossfade orchestration;
- declarative track-name masks;
- Three adapter clip binding and runtime lane construction;
- look-at target distribution;
- deterministic presence planning for cues, gaze targets, non-skeletal look-at outputs, and bounded procedural bone targets exposed as reusable library data;
- two-bone IK solve sanity, including diagonal target projection onto the upper-bone sphere;
- normalized two-bone IK correction quaternions;
- foot-plant planning for flat/moderate-ground contacts, optional too-steep ground-slope rejection, missing-contact degradation, ankle correction clamping, pelvis compensation, finite leg IK output, deterministic contact/influence stabilization, and reusable Three.js application/cleanup of pelvis plus leg correction quaternions with sanitized timing;
- viseme stack limiting with hostile input sanitization;
- configurable viseme smoothing, facial expression composition, and blink scheduler trigger/timing sanity;
- pose delta metrics across rotation, translation, and scale, including sign-equivalent/non-unit quaternion handling and max joint attribution.
- `poseDiscontinuityMetric()` for deterministic runtime/video validation of timestamped local-pose frames, reporting per-interval angular velocity in radians/sec plus translation and scale velocity in distance units/sec with optional angular, translation, and scale spike thresholds.
- navigation/path-following contracts for path-to-target movement, final arrival and turn-in-place behavior, finite path/controller/local-avoidance hardening, explicit blocked/repath outcomes, and snapshot/restore;
- deterministic multi-actor coordination for stable actor ordering, destination/resource/path-blocker reservation conflicts, denied-actor hold behavior, batch snapshot/replay equality, and a fast 20-actor deterministic replay fixture;
- interaction/equipment coordination for pickup/carry/drop/equip/unequip/use/sit/stand lifecycles, opaque socket/resource/anchor registries, invalid resource/socket/anchor rejection, resource/socket reservation handoff, conflicting actors/items/seats, cancellation/interruption, finite phase/event boundaries, snapshot/replay equality, a 12-actor deterministic fixture, attach/detach exactly-once handoff records, and seated/standing clearance-adapter behavior;
- root-motion authority/reconciliation for physics-driven, animation-driven, and hybrid modes; carrier none/layer/clip/bone/runtime-report selection priority and ties; local-vs-world conversion; collision partial consumption/residual reports; invalid/throwing adapter hardening; no-gain adapter clamping; ownership-token no-double-apply state including disabled token-history restore boundaries; stale carrier/source-basis layer replacement regression coverage; snapshot/replay equality; and deterministic coordinator root-motion report batching.

## Runtime Evaluation Diagnostics

`AnimationRuntime.evaluate()` keeps the realtime path lean by default and returns only the evaluated local/model poses plus active layer metadata. Consumers that need Ozz-style validation around a frame can call `evaluate({ diagnostics: true })` to receive sampled-layer and final local-pose diagnostics with layer id, clip id, joint/index, track/sample where applicable, and validation messages while still getting a normalized finite output pose. Sample-stage diagnostics also include translation, scale, rotation, and source-rest quaternion repair events from the tolerant sampler path.

`AnimationRuntime.update(deltaSeconds, { collectRootMotion: true })` returns a finite explicit `rootMotionDelta` plus deterministic per-layer contribution metadata for active override layers. Additive layers are excluded from root-motion collection, masks scale carrier ownership, and invalid/non-finite timing resolves to identity motion. Replacing a runtime layer with a different clip id no longer inherits prior clip-specific motion-carrier or source-basis metadata unless the caller explicitly supplies it again; replacing the same clip id preserves the legacy compatibility behavior, and callers may force clearing with `clearMotionCarrier` / `clearSourceBasisQuaternion`.

`RootMotionReconciler.reconcile()` is the optional next step after collection. It validates finite animation/controller motion, converts local actor deltas to world motion when requested, sends the requested displacement/yaw through a caller-owned `RootMotionWorldAdapter`, and reports accepted plus residual motion. It does not mutate controllers, Three mixers, VRM roots, or skeleton poses; ownership tokens and skeleton-root-motion declarations are the caller's guardrails against applying the same motion twice.

`resolveRootMotionCarrierHint(entry, { clip, skeleton })` is the explicit metadata handoff helper for carrier hints. It reads authoritative `source.rootMotion.carrier` first, then clip metadata fallbacks such as `rootMotionCarrier` only when manifest root-motion metadata is absent, and returns a validated `motionCarrier` for `AnimationRuntime` plus a concrete `reconcilerCarrierBinding` when the hint can be matched against runtime root-motion layer reports. The helper reports malformed, duplicate, conflicting, or skeleton-mismatched hints; it never applies motion, chooses an owner, wires app clips, or changes source-basis correction.

## Waifu Integration Gates

Run these from the consuming Waifu app checkout, shown as `<waifu-app-repo>`, after building both repositories and starting the app server. Set `WAIFU_RENDER_URL` to that app server URL.

```bash
npm run test:animation
npm run check
npm run build
PORT="<app-port>" HOST="<app-bind-host>" npm start
WAIFU_RENDER_URL="http://<waifu-app-host>:<app-port>/" WAIFU_RENDER_SCREENSHOT=cache/waifu-animation-integration/pass-4/render-check.png npm run render:check
WAIFU_RENDER_URL="http://<waifu-app-host>:<app-port>/" WAIFU_ANIMATION_RUNTIME_OUT_DIR=cache/waifu-animation-integration/pass-4/animations npm run visual:animations
WAIFU_RENDER_URL="http://<waifu-app-host>:<app-port>/" WAIFU_VISUAL_OUT_DIR=cache/waifu-animation-integration/pass-4/actions npm run visual:actions
WAIFU_RENDER_URL="http://<waifu-app-host>:<app-port>/" WAIFU_VISEME_OUT_DIR=cache/waifu-animation-integration/pass-4/visemes npm run visual:visemes
```

Important operational note: the Waifu production server should be restarted after `npm run build`. The current static server can serve a fresh `index.html` that references a newly hashed bundle before the running static route sees that new asset.

## Current Evidence

Final integration artifacts from the initial package integration were under the consuming app cache:

`<waifu-app-repo>/cache/waifu-animation-integration/pass-4`

Pass-4 results:

- `render:check`: passed with real VRM, `avatarReady=true`, `fallbackActive=false`, `animationReady=true`, WebGL active, `clips 6/564`.
- `visual:animations`: passed with 564 manifest clips, 555 unique clip assets, zero asset issues, zero runtime issues, and representative debug playback for idle, conversation, and gesture clips.
- `visual:actions`: passed with 9 captures, recorded WebM, zero motion issues, and zero bad logs.
- `visual:visemes`: passed with recorded WebM, zero bad logs, mouth max `0.227`, target max `0.244`, and all five viseme channels active.
- Manual artifact review checked real-avatar render, action contact sheet, viseme contact sheet, and final viseme screenshot. No fallback avatar, pose explosion, or stuck-open mouth was observed in those reviewed artifacts.

Targeted facial-runtime validation after moving facial/blink composition into `Waifu-Animation`:

- Artifact directory: `<waifu-app-repo>/cache/waifu-animation-foundation/2026-06-08/facial-runtime/visemes`
- Command: `WAIFU_RENDER_URL="http://<waifu-app-host>:<app-port>/" WAIFU_VISEME_OUT_DIR=cache/waifu-animation-foundation/2026-06-08/facial-runtime/visemes npm run visual:visemes`
- Result: passed with recorded WebM, zero bad logs, mouth max `0.285`, target max `0.340`, eight mouth/target changes, and all five viseme channels active.

Targeted presence-planner validation after moving deterministic cue/gaze/body target planning into `Waifu-Animation`:

- Artifact directory: `<waifu-app-repo>/cache/waifu-animation-foundation/2026-06-08/presence-planner/actions`
- Command: `WAIFU_RENDER_URL="http://<waifu-app-host>:<app-port>/" WAIFU_VISUAL_OUT_DIR=cache/waifu-animation-foundation/2026-06-08/presence-planner/actions npm run visual:actions`
- Result: passed with nine captures, recorded WebM, zero bad logs, zero motion issues, and bounded pose deltas from `0.0097` to `0.0352` across idle, speaking, thinking, emphasize, wave, listening, and shrug states.

Historical targeted rendered foot-plant application validation after adding the reusable Three.js application hook:

- Artifact directory: `<waifu-app-repo>/cache/waifu-animation-foundation/2026-06-08/foot-plant-apply/animations`
- Command: package/Waifu visual gate using the then-available foot-plant application flag.
- Result: passed with recorded WebM, final screenshot, 564 manifest clips, 555 unique clip assets, zero asset/runtime issues, and rendered foot-plant application telemetry for walk, jog, and stand-to-walk representatives. Each locomotion representative produced six planted samples, six active applied samples, six pelvis samples, and twelve leg/ankle correction samples. Max correction remained within the 0.22 m clamp (`0.182` max); minimum target reach remained at or above `0.974`. This remains evidence for the reusable package hook, not current Waifu skeletal application policy.

Final broad visual validation after the foot-plant hook:

- `WAIFU_RENDER_URL="http://<waifu-app-host>:<app-port>/" WAIFU_VISUAL_OUT_DIR=cache/waifu-animation-foundation/2026-06-08/final-actions npm run visual:actions`: passed with nine captures, recorded WebM, zero bad logs, zero motion issues, and pose deltas from `0.0082` to `0.0299`.
- `WAIFU_RENDER_URL="http://<waifu-app-host>:<app-port>/" WAIFU_VISEME_OUT_DIR=cache/waifu-animation-foundation/2026-06-08/final-visemes npm run visual:visemes`: passed with recorded WebM, zero bad logs, mouth max `0.255`, target max `0.277`, seven mouth/target changes, and all five viseme channels active.

## Active Manifest Status

The active Waifu manifest expands to 564 entries: 9 curated clips plus 555 generated commercial-pack entries. The current manifest has zero entries marked `rejected` or `quarantined`, and the latest asset inspection reported zero clip asset issues.

Root-motion manifest metadata is intentionally split between policy and provenance. `source.rootMotion.policy` says how consumers should treat the runtime clip (`none`, `preserved`, or `stripped-to-in-place`). Optional `source.rootMotion.provenance` records how the root-carrier translation reached that state (`not-authored`, `preserved-in-clip`, `stripped-during-conversion`, or `requires-runtime-stripping`). Legacy manifests that only set `{ "policy": "stripped-to-in-place" }` remain readable and report `rootMotionProvenance: "unknown"`; asset reports also include root-carrier translation track counts so consumers can distinguish current binary state from missing provenance. Moving root/hips yaw is now validated alongside root-carrier translation: if a clip keeps carrier yaw while stripping translation, declare the mixed ownership explicitly with `source.rootMotion.yawPolicy: "preserved"` (or the clip metadata fallback `rootMotionYawPolicy`).

Three runtime clip setup applies the translation and yaw channel policies independently after UUID binding. `translationPolicy: "stripped-to-in-place"` removes root/hips/pelvis position tracks and `yawPolicy: "stripped-to-in-place"` removes root/hips/pelvis quaternion carrier tracks, except for declared residual pelvis carriers, which keep both. A residual carrier (`isResidualRootCarrier`) is a stripped hips carrier in `meters-target-rest-offset` units whose net trajectory was baked out (`bakeMode: "remove-linear-trajectory"`, owned by `director-xz` or `none` with `contact-aware-stationary` support) or a `vertical-transition` carrier (`isVerticalTransitionRootCarrier`); its remaining pelvis translation and rotation are pose content relative to an externally owned root. The manifest validator and the Three runtime share these predicates, so a moving residual carrier the validator accepts is the carrier the runtime plays. Non-looping clips become overlay-lane clips under `OVERLAY_UPPER_BODY_TRACK_POLICY`, which leaves the legs, fingers and the pelvis carrier (position and rotation) to the base lane: the pelvis is the legs' parent, so an overlay pelvis over base legs would swing planted feet. Vertical-transition clips are the exception and keep the whole body. Declare `yawPolicy: "preserved"` when the skeleton path intentionally keeps carrier yaw so controller/model-root application can make an explicit ownership decision instead of double-applying actor yaw.

Importer plans are non-mutating unless motion extraction is explicit. A missing `motion`/`rootMotion` section disables extraction; `motion: {}` or `motion: true` opts into the Ozz-style defaults. Per-channel `axes: "none"` disables that channel instead of creating empty translation tracks or falling back to yaw.

`.waifuanim.bin` payloads preserve JSON-compatible `AnimationClip.metadata`, including root-motion policy/provenance and carrier authority hints, so binary roundtrips do not lose fallback policy metadata. Manifest `source.rootMotion` remains authoritative when present, and `RootMotionReconciler` still requires explicit runtime carrier and ownership-token declarations before any world/model application.

Manifest entries can opt into required resolved joint coverage with `source.requiredHumanBones` and `source.requiredJoints`. These arrays are validation policy only: if present, `inspectAnimationAsset` and `validateAnimationManifestAssets` reject decoded clips whose target-skeleton `jointCoverage` does not include every declared humanoid bone or named joint. No category-level requirements are inferred when these fields are omitted.

The generated commercial-pack library currently records explicit root-motion policy metadata but not conversion provenance:

- 223 generated `root-motion-*` entries are marked `source.rootMotion.policy: "stripped-to-in-place"`.
- Those clips currently omit hips/pelvis translation tracks; package asset reports expose this as zero root-carrier translation tracks with unknown provenance until the Waifu conversion manifest records `source.rootMotion.provenance: "stripped-during-conversion"`.
- `visual:animations` now samples representative paid idle/conversation clips plus walk, jog, and stand-to-walk root-motion candidates.

## Known Limits

- The package has IK, look-at, facial, Three adapter, and `PresencePlanner` foundations. See `docs/architecture.md` for the current Waifu skeletal runtime policy this validation assumes.
- The package has navigation contracts, `CharacterPathFollower`, and `CharacterWorldCoordinator` foundations. These validate deterministic library handoffs only; they do not validate a concrete Waifu navmesh, tavern/guild-hall fixture map, local avoidance algorithm, AI schedule, or rendered multi-avatar scene.
- The package has root-motion authority and collision-reconciliation contracts. These validate deterministic accepted/residual reports only; they do not validate a concrete Waifu physics engine, VRM/model-root application site, or rendered stride/weight-transfer proof.
- The package has interaction/equipment contracts and state-machine tests. These validate deterministic library handoffs only; they do not validate concrete Waifu prop parenting, Object3D/VRM lifecycle, physics/inventory/use effects, tavern/guild-hall content, or rendered sitting/prop/reach proof.
- The package exposes an Ozz-inspired foot-plant planning job, reusable two-bone IK correction quaternions, and optional Three.js application hooks. Those remain reusable library capabilities, but current Waifu visual gates should not rely on app-side foot-plant application flags.
- The current visual gates validate standing, speaking, listening, thinking, shrug/wave/emphasis behavior, debug clip playback, representative in-place walk/jog/stand-to-walk root-motion candidates, non-skeletal look-at/face/viseme cues, and idle transitions. They do not yet validate a full locomotion state machine, sitting, stretching, arbitrary rendered foot planting, preserved root-motion application, prop attachments, or multi-avatar retargeting.

## 2026-06-08 Final Hardening Pass

Changes validated in this pass:

- Added Ozz-style thresholded override pose blending and runtime threshold configuration.
- Added reusable Three `applyThreePresenceTargets` procedural target application for consumers that opt into procedural skeletal targets; see Known Limits for current Waifu usage policy.
- Rebuilt package `dist/` and Waifu production client bundle.

Commands run:

```bash
# <waifu-animation-repo>
npm run check
npm test
npm run build

# <waifu-app-repo>
npm run check
npm run test:animation
npm run build
PORT="<app-port>" npm run start
WAIFU_RENDER_URL="http://<waifu-app-host>:<app-port>/" \
  WAIFU_RENDER_SCREENSHOT=cache/waifu-animation-final-hardening/render-check-current.png \
  npm run render:check
WAIFU_RENDER_URL="http://<waifu-app-host>:<app-port>/" \
  WAIFU_VISUAL_OUT_DIR=cache/waifu-animation-final-hardening/actions-current \
  npm run visual:actions
WAIFU_RENDER_URL="http://<waifu-app-host>:<app-port>/" \
  WAIFU_ANIMATION_RUNTIME_OUT_DIR=cache/waifu-animation-final-hardening/animations-current \
  npm run visual:animations
WAIFU_RENDER_URL="http://<waifu-app-host>:<app-port>/" \
  WAIFU_VISEME_OUT_DIR=cache/waifu-animation-final-hardening/visemes-current \
  npm run visual:visemes
```

Artifacts:

- Render screenshot: `<waifu-app-repo>/cache/waifu-animation-final-hardening/render-check-current.png`
- Action contact sheet: `<waifu-app-repo>/cache/waifu-animation-final-hardening/actions-current/contact.png`
- Action video: `<waifu-app-repo>/cache/waifu-animation-final-hardening/actions-current/page@17b0a07f739b0792e76caeae4ca55cf9.webm`
- Animation video: `<waifu-app-repo>/cache/waifu-animation-final-hardening/animations-current/page@16fd40741149087b1cccc1f070e86d7f.webm`
- Viseme video: `<waifu-app-repo>/cache/waifu-animation-final-hardening/visemes-current/page@360eea484cd5223c37d2f88b89c35951.webm`
- Viseme final screenshot: `<waifu-app-repo>/cache/waifu-animation-final-hardening/visemes-current/final.png`

Results:

- Package check/test/build passed.
- Waifu check/test/build passed.
- Render gate passed with real avatar, animation-ready runtime, WebGL, post-processing, MSAA, and no bad logs.
- Action visual gate passed: 9 captures, video recorded, bounded pose deltas (`0.0084`–`0.0307` after idle baseline), no motion issues, no bad logs.
- Animation runtime gate passed: 564 manifest clips, 555 unique assets, and no asset/runtime issues. Historical runs also validated the reusable foot-plant application hook, but current Waifu skeletal policy is authored clips only.
- Viseme gate passed: 90 samples, video recorded, no bad logs, mouth max `0.321`, target max `0.34`, all five viseme channels active.

Note: an initial visual run accidentally targeted an already-running app server from an older deployment. The final evidence above targets a fresh app server serving the rebuilt client bundle.
