# Mandatory Rust/WASM animation kernel

Status: ABI v1.7. The retained Rust/WASM kernel is mandatory for the migrated numeric runtime. The package builds and ships a portable scalar-WASM artifact and a SIMD128-WASM artifact. Runtime initialization is fail-closed; there is no TypeScript execution fallback in `src/wasm-kernel.ts` or `src/runtime-wasm.ts`.

## Required initialization

```ts
const initialized = await loadWaifuAnimationWasmKernel({
  // Optional hosting overrides. Packaged URLs are used when omitted.
  source: { url: scalarUrl },
  simdSource: { url: simdUrl },
  requiredFeatures
});

const backend = createWasmAnimationRuntimeBackend(initialized, skeleton);
const runtime = new AnimationRuntime(backend);
```

`loadWaifuAnimationWasmKernel` detects SIMD128 with `WebAssembly.validate`. A SIMD-capable engine selects `waifu_animation_kernel.simd.wasm`; a non-SIMD engine selects `waifu_animation_kernel.scalar.wasm`. A selected-asset fetch/compile/instantiate/ABI/feature/mode failure rejects with `WaKernelInitializationError`. It never retries through TypeScript and does not silently downgrade a SIMD-capable engine to another implementation. `createWasmAnimationRuntime` is the async convenience factory and has the same rejection behavior.

Initialization errors have stable codes:

- `webassembly-unavailable`
- `missing-asset`
- `asset-load-failed`
- `instantiate-failed`
- `abi-mismatch`
- `required-feature-missing`
- `malformed-exports`
- `memory-initialization-failed`

Malformed retained jobs return ABI status codes at raw seams. Checked facade operations throw `WaKernelJobError` with the job and status. Capacity, handle, bounds, alignment, unsupported-export, and internal errors never invoke a TypeScript numeric implementation.

There is no process-global avatar state in TypeScript. Each `WaifuAnimationWasmKernel` is an instantiated module/memory, and each skeleton/avatar/clip/sampling/skinning/pose context owns independent handles and retained offsets. Synchronous facades are valid only after callers possess an initialized kernel/context. Multiple avatars may share one immutable initialized module but never pose arenas, caches, descriptors, or handles.

## Artifacts and SIMD dispatch

`npm run build:wasm` produces:

- `dist/wasm-kernel/waifu_animation_kernel.scalar.wasm`
- `dist/wasm-kernel/waifu_animation_kernel.simd.wasm`

Each is the release `cargo build` output (opt-level 3, LTO) passed through binaryen's `wasm-opt -O3` (the pinned
`binaryen` devDependency, run by `scripts/build-wasm-kernel.mjs` with only the WebAssembly features rustc emitted).
No fast-math: results are bit-identical to the unoptimized output.

The SIMD build enables `wasm32 simd128` and Cargo feature `simd`. SIMD v128 loads, splats, multiplies, adds, and stores execute in the matrix hot path used by:

1. local-to-model parent × local matrix propagation, including root/range updates;
2. model × inverse-bind skinning palette construction.

ABI exports `wa_execution_mode()` and `wa_simd_execution_count()`. The latter increments only in SIMD matrix implementations. Tests require the SIMD feature bit, reported mode, scalar/SIMD parity, and a counter increase after a retained matrix job. The artifact audit also records the SIMD opcode-prefix byte delta; the execution counter is the stronger proof that selected v128 code ran.

Pose blend/additive/normalize, packed sampling, procedural corrections, and CPU vertex influence accumulation currently use the common scalar Rust implementation inside both artifacts. This is intentional per-job dispatch: the SIMD artifact is real, while jobs without a proven SIMD implementation keep exact scalar-WASM semantics.

## Ozz-style data and job contract

- Local poses are padded groups of four joints in contiguous SoA order: translation xyz, quaternion xyzw, scale xyz.
- Model poses and palettes are contiguous column-major matrices.
- Immutable skeleton parents, packed tracks/times/values, inverse binds, remaps, indices, and weights are copied at setup.
- Sampling contexts retain coherent lower-key cursors and explicit reset state.
- Between keys the way is straight (quaternions: slerp), as in Ozz. With the smooth flag (`smooth` in the sampling and runtime backend options) the corners at the keys are rounded: the curve goes exactly through every key, is Catmull-Rom where keys are evenly spaced, stays straight along a long gap, and closes over the seam of a loop.
- Every job validates handles, generations, capacities, alignment, bounds, hierarchy/ranges, and output aliasing before execution.
- Pose arenas and typed views survive memory growth through one memory-buffer/epoch contract. Callers refresh only when `wa_memory_epoch` or `wa_refresh_views_required` changes.
- Setup may grow linear memory; steady-state jobs do not allocate or grow memory.
- Handle tables are fixed per kernel instance: at most 128 live skeletons, avatars, packed clip assets, sampling contexts and skinning jobs each (every pose arena and local-to-model context holds one skeleton and one avatar). A create beyond that returns `WA_ERR_CAPACITY` (the facade throws) until a handle of that kind is destroyed. A runtime backend holds one sampling context per bound layer (at most its `maxLayers`), and every backend on a kernel draws from the same 128.
- Destruction is explicit and deterministic. Stale generations fail with `WA_ERR_BAD_HANDLE`.
- Destroyed objects return their heap ranges through `wa_free` (ABI 1.7). The kernel keeps released ranges in a bounded, coalesced first-fit free list that `wa_alloc` uses before the bump pointer grows, so create/destroy cycles (clip assets and sampling contexts follow layer changes) do not grow linear memory over a long session. Releasing a range twice or one outside the allocated heap fails with `WA_ERR_INVALID_ARG`.

Semantics preserved by scalar and SIMD artifacts include finite repair, quaternion hemisphere selection and normalization, signed scale/additive ratios, mask truncation and zero-fill, blend threshold/rest fallback, loop/clamp/seek cache behavior, parent-before-child multi-root/range propagation, restored-last and explicit skin weights, joint remaps, normals/tangents, and ordered two-bone/aim/foot correction descriptors.

## Inventory

### Migrated retained jobs (mandatory WASM execution)

| Family                      | Rust ABI / facade                                                         | TypeScript role                                              |
| --------------------------- | ------------------------------------------------------------------------- | ------------------------------------------------------------ |
| Local-to-model              | `wa_local_to_model`, `WasmLocalToModelContext`, pose-arena `localToModel` | descriptor setup and output materialization only             |
| Blend/masks/normalize       | `wa_blend_poses`, `wa_normalize_pose`, `WasmPoseArenaContext`             | layer scheduling and compact descriptor writes               |
| Additive                    | `wa_additive_delta`, `wa_apply_additive`                                  | scheduling and mask slot ownership                           |
| Packed sampling/composition | retained clip/sampling handles and `wa_sample_packed_clip*`               | import-time packing, clip identity, cache reset scheduling   |
| Palette/CPU skinning        | retained skinning handle, `wa_build_skinning_palette`, `wa_skin_vertices` | geometry layout adaptation and upload ownership              |
| Procedural corrections      | `wa_apply_procedural_corrections`                                         | contact/policy resolution and ordered descriptor submission  |
| Retained runtime chain      | `WasmAnimationRuntimeBackend`                                             | ids, fades, priorities, root-motion orchestration, lifecycle |

The migrated facades contain no `runOrFallback`, `sampleTimeOrFallback`, forced-disable seam, `kind: "typescript"`, or fallback backend. Unsupported source-basis callbacks, unpackable clips, capacity overflow, diagnostics requests on the retained backend, and non-success statuses fail explicitly.

### Intentional nonnumeric TypeScript orchestration

These remain shipped and runtime-reachable by design:

- manifests, includes, URL/loading policy, importer/config planning, binary wrappers, validation and debug/report objects;
- clip string/humanoid target resolution and one-time packed-asset construction;
- animation ids, layer ownership, crossfade/fade scheduling, priorities, motion-carrier selection, and root-motion interval policy;
- contact acquisition/raycast callbacks, foot lock/stick state, bilateral support choice, pelvis policy, rejection reasons, and correction descriptor ordering;
- Three.js/VRM adaptation, `Object3D`/`BufferGeometry`, renderer uploads, materials, and app integration;
- memory view refresh, handle ownership, and public object materialization outside retained hot loops.

### Remaining shipped TypeScript numeric code

The package root exports no TypeScript clip-sampling, pose-composition, hierarchy-propagation, skinning, or IK execution (`scripts/audit-shipped-runtime.mjs` enforces this), and `AnimationRuntime` requires a WASM backend. Internal scalar code remains only where it is not part of the per-frame runtime: `src/clip-sampling.ts` (stateless clip/track sampling for offline motion extraction, raw-animation tooling, asset validation, and Three clip conversion), root-motion interval sampling in `src/motion.ts`, and the IK solvers in `src/ik-core.ts` behind `applyThreeTwoBoneIk`.

Source-basis callbacks must be baked into packed clips before entering the mandatory runtime. Retained runtime diagnostics must use an explicit offline/reference evaluation path; requesting diagnostics does not switch execution backend.

### Test-only references

Scalar differential references live under `tests/reference/**` and keep only their execution paths; types, validation, and shared helpers are imported from `src`. `tests/wasm-kernel-contract.test.ts`, `tests/wasm-procedural-corrections.test.ts`, and `benchmarks/wasm-kernel-baseline.ts` compare the kernel against them. They are excluded by `package.json#files` and are not imported from shipped `src/`.

## Validation and benchmark contract

Required gates:

- scalar and SIMD Rust build, fmt, clippy, and unit tests;
- scalar/SIMD differential fixtures, deterministic repeats, malformed handles/bounds/statuses, lifecycle, memory growth/epoch, and independent contexts;
- required initialization rejection tests with no TypeScript execution fallback;
- package dry run containing both WASM artifacts and declarations;
- TypeScript checks, runtime tests, lint/format/knip/publint/audit/coverage/cycles, and `git diff --check`;
- `npm run bench:wasm-kernel:simd -- --smoke` (directional) and a steadier non-smoke run.

The SIMD benchmark reports startup, setup, memory, local-to-model, and a retained blend/additive/normalize/local-to-model chain separately. Checksums, max absolute difference, mode, feature bits, and SIMD execution count are mandatory. SIMD remains the selected artifact on supported engines even if one measured row is slower; per-job code inside that artifact may remain scalar until a lane is both exact and useful.

### x64 baseline (2026-07-22 UTC)

Command: `npm run bench:wasm-kernel:simd -- --iterations 5000 --warmup 500 --joints 72`.

| Measurement                                         |           scalar-WASM |             SIMD-WASM |
| --------------------------------------------------- | --------------------: | --------------------: |
| Startup (one ordered run; compile/cache sensitive)  |             16.065 ms |              0.436 ms |
| Retained setup                                      |              2.308 ms |              0.913 ms |
| Linear memory after setup                           |           1,114,112 B |           1,114,112 B |
| Local-to-model, 72 joints                           | 0.004669 ms/iteration | 0.003451 ms/iteration |
| Blend + additive + normalize + local-to-model chain | 0.053238 ms/iteration | 0.051676 ms/iteration |

Parity guard: maximum matrix component difference `7.152557373046875e-7`; retained-chain checksums `37.80746214278042` (scalar) and `37.80746309645474` (SIMD). The SIMD-only execution counter advanced from `390571` to `781071`. Artifact sizes were 68,631 B scalar and 68,313 B SIMD; raw `0xfd` byte counts were 22 and 145 respectively.

Startup numbers are not an A/B speed claim because scalar was instantiated first and engine caching/order can dominate. The 5,000-iteration steady-state rows are the selection evidence. A separate smoke run showed SIMD local-to-model slower (0.006734 vs 0.005475 ms) while its retained chain was faster (0.071206 vs 0.078364 ms), confirming that short runs are noisy and must be reported honestly.
