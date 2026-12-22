# Waifu-Animation

`Waifu-Animation` is a browser- and renderer-agnostic humanoid/VRM animation library. Its migrated numeric runtime is a mandatory Rust/WASM kernel behind TypeScript lifecycle and renderer adapters.

The architecture follows the Ozz Animation runtime model where it is useful for a TypeScript/VRM runtime:

- skeletons are stable parent-index arrays with local rest poses;
- animation clips are sampled into local-space pose buffers;
- ordinary blending, additive blending, partial masks, and priority are explicit;
- local poses are converted to model-space matrices at a clear pipeline boundary;
- IK, look-at, facial, viseme, scheduler, debug, and validation helpers are optional reusable systems layered around the core pose pipeline.

This project does not embed Ozz C++ source. It mirrors Ozz job, SoA, hierarchy, and lifecycle boundaries in Rust/WASM and TypeScript orchestration. Ozz Animation is MIT licensed; see `docs/ozz-reference.md` for attribution and design notes.

The WASM kernel links the Rust crate `libm` (a port of musl's math library); its license is in `THIRD_PARTY_NOTICES.md`, which the package ships.

See also:

- `docs/architecture.md` for module boundaries, frame order, and the Waifu integration contract.
- `docs/wasm-kernel-architecture.md` for the mandatory Rust/WASM contract, ABI, memory layout, inventory, benchmark harness, and gates.
- `docs/character-controller.md` for Character Controller conventions, current API, usage, and roadmap boundaries.
- `docs/validation.md` for package gates, Waifu visual gates, artifact examples, and current limitations.
- `docs/ozz-reference.md` for Ozz attribution and intentional differences.

## Install

For the sibling Waifu checkout:

```bash
npm install ../Waifu-Animation
```

During local development, build this package before running the Waifu app:

```bash
npm install
npm run build
npm test
```

`npm run build` also builds `dist/wasm-kernel/waifu_animation_kernel.scalar.wasm` and `waifu_animation_kernel.simd.wasm`. Initialization feature-detects SIMD128, selects SIMD when supported, and otherwise uses scalar-WASM compatibility. Missing assets, instantiate errors, ABI mismatches, missing features, and execution-mode mismatches reject with `WaKernelInitializationError`; the migrated runtime never executes a TypeScript numeric fallback.

`buildPackedRuntimeAnimation(clip, skeleton)` packs a clip's keys into `Float32Array` time/value buffers, the kernel's float32 keys, and says where each track's lie. Packed format version 3 has no iframe or seek tables: the kernel finds its keys by their times. Typed arrays cannot be frozen, so treat a packed animation's buffers as read-only: `kernel.createPackedClipAsset(skeleton, packed)` validates what it is given before copying it in, and `kernel.createPackedClipAssetFromClip(skeleton, clip)` builds and uploads in one step, validating once. To keep the build off the frame that first plays a clip, build the packed form elsewhere (a worker: it is structured-cloneable, and its buffers transferable) and hand it to `WasmAnimationRuntimeBackend.adoptPackedClip(packed)`: the backend validates it (unless told that it comes straight from the builder), takes ownership and returns the clip to give to layers. Its tracks are views on the packed keys, so they exist once, and binding it later uploads them without building or validating them again. `applyThreeRuntimeEntryPolicies(entry, clip)` leaves the tracks an entry plays in its lane, for a caller that retargets and packs off the main thread.

`kernel.createSkinningContext(options)` copies immutable inverse binds, remaps, indices, weights, and layouts once. Callers update retained views and call `run()` or the raw `runRetained()` status seam without per-vertex JS objects or steady-state memory growth. Non-success statuses throw or remain explicit; they never invoke `skinVertices`. Three.js geometry/upload/material ownership remains outside WASM. Destroy contexts at mesh/avatar lifecycle boundaries; the allocator is bump-only and does not reclaim bytes.

Use `await createWasmAnimationRuntime(skeleton, kernelOptions)` or inject `createWasmAnimationRuntimeBackend(initializedKernel, skeleton)` after required async initialization. The resulting synchronous evaluation facade is valid only while its context is alive. Scheduling, fades, root-motion reports, and final object materialization remain TypeScript-owned; unsupported callbacks, malformed jobs, and capacity failures are explicit errors. Retained handles must be released with `runtime.dispose()`. The package root no longer exports direct TypeScript clip-sampling, pose-composition, hierarchy-propagation, skinning, or IK execution. Differential scalar references live under `tests/reference/**` and are excluded from the package.

## Public Modules

- `math`: deterministic random helpers, transform math, quaternion interpolation, matrix composition.
- `skeleton`: Ozz-style skeleton representation, humanoid mapping, validation, and offline construction; runtime local-to-model execution is WASM-owned.
- `wasm-kernel`: required scalar/SIMD asset loader, typed initialization/job failures, immutable packed assets, per-avatar sampling caches, reusable SoA pose arenas, composition, local-to-model, skinning, and procedural jobs.
- `attachments`: renderer-agnostic Ozz-style joint attachment transform helpers.
- `clip`: binary-backed clip types, import-time packing, validation, quaternion continuity, and offline inspection; runtime sampling uses retained WASM contexts.
- `loop-seam`: `blendLoopSeam` spreads a looping clip's end-to-start mismatch over its final window so captured loops wrap without a snap.
- `tracks`: generic user-channel tracks, sampling, optimization, and bounded edge triggering.
- `motion`: offline root-motion extraction and generic motion-track planning; `AnimationRuntime` samples active clip carriers through its retained WASM backend.
- `waifu-animation/tooling` (subpath export): offline authoring helpers for converters and diagnostic scripts — `extractRawRootMotion` (with its option/result types) and `sampleTrack`. These are TypeScript numeric paths for build-time tooling, not the runtime frame pipeline.
- `root-motion-authority`: explicit physics-driven, animation-driven, and hybrid root-motion authority contracts, runtime carrier selection from `AnimationRuntime` reports, no-double-apply ownership tokens, and engine-agnostic collision reconciliation.
- `character-controller`: deterministic, engine-agnostic avatar controller foundation for fixed-step movement intent, facing, gait speed, posture/locomotion phases, jump buffering/coyote timing, world-adapter boundaries, animation-facing parameters/events, and snapshot/restore.
- `navigation`: renderer/physics-agnostic destination/path/waypoint/corridor, topology sampling/path-planning, traversal-link, and local-avoidance contracts plus deterministic `CharacterPathFollower` output to controller movement/facing intent.
- `interactions`: reusable deterministic pickup/carry/drop/equip/unequip/use/sit/stand contracts with opaque socket/resource/anchor registries, resource/socket reservation requests, ownership locks, reach/attachment handoff outputs, semantic animation requests/events, cancellation/failure, and snapshot/restore.
- `world-coordinator`: deterministic multi-actor batching for existing controllers with stable actor ordering, per-actor seeded state, destination/resource/path-blocker reservation arbitration, path-follower coordination, and batch snapshot/restore.
- `character-animation-graph`: deterministic, clip-agnostic request graph that turns controller animation state/events into semantic locomotion, posture, airborne, and action playback/blend/transition requests with hysteresis, debouncing, bounds, and snapshot/restore.
- `character-animation-binding`: reusable semantic binding registry/resolver that maps graph request ids to opaque clip asset ids plus runtime lane, layer, mask, loop, fade, priority, blend-mode, and playback policy metadata without importing Three/VRM APIs or choosing app-specific assets.
- `character-animation-runtime-applier`: stateful renderer-agnostic bridge from resolved graph bindings to `AnimationRuntime` layers with owned layer namespacing, caller-supplied clip/mask lookup, stale layer retirement, one-shot action identity tracking, and no root-motion authority decisions.
- `pose`: pose/mask types, mask construction, and validation; runtime blend/additive/normalize jobs are WASM-owned.
- `skinning`: typed skinning descriptors and validation; retained palette/vertex execution is exposed by `wasm-kernel`.
- `baked`: Ozz baked-sample style camera-joint, rigid-instance matrix, and bounds helpers.
- `runtime`: deterministic layer stack, crossfades, priorities, explicit root-motion delta collection, and final local/model pose evaluation.
- `masks`: declarative track-name policies for renderer adapters.
- `manifest`: manifest includes, duplicate/id validation, clip asset inspection, usable/rejected clip helpers.
- `importer-config`: typed planning helpers for Ozz-style offline config slices without owning extraction tooling.
- `procedural`: look-at distribution, seeded attention/idle scheduling helpers.
- procedural correction execution: retained WASM two-bone, aim, and foot descriptors; TypeScript keeps contact queries and policy planning.
- `face`: viseme mixer, expression mixer, blink scheduler.
- `retargeting`: VRM humanoid helpers and rest-pose quaternion retargeting.
- `binary`: versioned `.waifuanim.bin` encode/decode for animation keyframe payloads.
- `three`: Three.js `AnimationClip`/`AnimationMixer` adapter for decoded authored animation clips, track policies, runtime clip lanes, action preparation, base-loop seam/transition policy helpers, overlay fade helpers, sanitized clip snapshots, reusable procedural application hooks (including `applyThreeTwoBoneIk` for world-space two-bone IK on live bones), skinned/debug geometry and instancing adapters, and base/overlay/debug influence diagnostics.
- `debug`, `validation`, and `asset-validation`: pose metrics, invalid transform diagnostics, runtime snapshots, input checks, and manifest/clip asset validation.

## Pipeline

The canonical frame pipeline is:

1. Sample base clips into retained local-space pose buffers through WASM.
2. Blend base layers by normalized weights.
3. Apply posture, locomotion, and idle layers.
4. Apply partial-body and additive layers through masks.
5. Normalize and validate local pose quaternions.
6. Convert local pose to model-space matrices.
7. Optionally collect blended motion-carrier interval deltas from active override layers as explicit root-motion output; collection does not apply or strip motion from the skeleton pose.
8. If a consumer opts into world root motion, route the selected finite animation delta plus any controller/physics displacement through `RootMotionReconciler` using explicit local-vs-world space, authority mode, collision adapter, and ownership token declarations. The result is report-only until Waifu applies it to exactly one owner.
9. Optionally run interaction/equipment coordination after controller/navigation reservation resolution. `CharacterInteractionCoordinator` emits semantic animation requests, approach/alignment/contact/exit anchors, reach target windows, and attach/detach ownership changes; consumers apply those outputs to their own world objects, IK solvers, and renderers.
10. Optionally run procedural look-at/aim, foot-plant, and IK jobs through explicit library hooks for consumers that opt into procedural skeletal corrections.
11. Emit skeletal pose plus facial/viseme expression weights and non-skeletal cue data to the consumer.

Waifu remains responsible for VRM model loading, browser rendering, websocket state, audio playback, visual capture, concrete navmesh/topology/collision adapters, local avoidance implementations, AI/schedules, concrete tavern/guild-hall resources, Object3D/VRM prop lifecycle, physics bodies, and content-specific use effects. Under the current Waifu app policy, authored animation clips played through Three `AnimationMixer` are the only runtime source of skeletal bone/joint rotations. `Waifu-Animation` still owns reusable math, manifests, validation, retargeting, Three clip binding, semantic request-to-clip/lane binding, runtime clip lane setup, generic lane blend/action policy, deterministic controller/navigation/interactions/coordinator/root-motion decisions, non-skeletal look-at/face/viseme cues, and optional IK/look-at/foot-plant/procedural job APIs for other consumers or future Waifu policies.
