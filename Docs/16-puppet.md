# 16 — Posable Puppet (Mannequin)

## Goal
Add an artist's mannequin to the Library: a human figure made of rigid body parts linked by joints (bones). The user can select any body part, rotate it around its joint, and everything further down the chain follows (rotate the shoulder → the forearm and hand move with it). Poses are saved with the scene and work with undo/redo, overlays and shaders, just like primitives.

---

## Key decisions

| Decision | Choice | Why |
| :--- | :--- | :--- |
| Body style | **Segmented wooden mannequin**: one rigid mesh per body part | This is what artists use for perspective/gesture work. No skin deformation needed. |
| Bones | Hierarchy of `THREE.Bone` objects, with each part mesh parented to its bone | `Bone` is just an `Object3D`, so rotating a parent moves its children for free. Using `Bone` (not plain `Object3D`) lets `SkeletonHelper` draw the skeleton overlay. |
| `SkinnedMesh`? | **Not in v1** | Skin weights add complexity, and rigid parts look better for a drawing aid. It can be added later as a "smooth body" option on the same skeleton. |
| Rig format | **Data-driven** rig definition (joint name, parent, offset, part shape, limits) | One table drives building, limits, mirroring, presets and serialization. |
| Body part meshes | Built with the same `isBaseMesh` / `isDefaultEdges` / `isXYZEdges` child structure as `createPrimitive()` | `+page.svelte` already toggles overlays and shaders by traversing these `userData` flags, so the puppet gets edges, XYZ lines and shaders automatically. |
| Posing | **FK first** (rotate joints). IK (drag the hand or foot) comes in a later step. | FK fits the existing `TransformControls` rotate gizmo directly. |
| Scene object | One scene object per puppet, with a new `ObjectType` `'puppet'` | It shows as one item in the Scene panel and moves as a whole. Body parts are sub-selections, not separate scene objects. |

---

## Skeleton

Figure height: **1.8 units**, using 8-head proportions (1 head ≈ 0.225). Feet rest at `y = 0`. All numbers are starting values to tune by eye.

```
pelvis (root)
├── spine
│   └── chest
│       ├── neck
│       │   └── head
│       ├── clavicle.L ── upperArm.L ── forearm.L ── hand.L
│       └── clavicle.R ── upperArm.R ── forearm.R ── hand.R
├── thigh.L ── shin.L ── foot.L
└── thigh.R ── shin.R ── foot.R
```

There are 19 joints. Hands are a single "mitten" part in v1; fingers are a possible later add-on.

| Joint | Parent | Offset from parent (x, y, z) | Body part shape |
| :--- | :--- | :--- | :--- |
| pelvis | — | (0, 0.95, 0) | Rounded box (hips) |
| spine | pelvis | (0, 0.10, 0) | Capsule (abdomen) |
| chest | spine | (0, 0.22, 0) | Rounded box, tapered (ribcage) |
| neck | chest | (0, 0.20, 0) | Cylinder |
| head | neck | (0, 0.10, 0) | Egg (scaled sphere) + jaw block |
| clavicle.L/R | chest | (±0.04, 0.17, 0) | none (shoulder offset only) |
| upperArm.L/R | clavicle | (±0.15, 0, 0) | Capsule, length 0.30 |
| forearm.L/R | upperArm | (0, −0.30, 0) | Capsule, length 0.26 |
| hand.L/R | forearm | (0, −0.26, 0) | Flattened box, 0.18 |
| thigh.L/R | pelvis | (±0.10, −0.05, 0) | Capsule, length 0.44 |
| shin.L/R | thigh | (0, −0.44, 0) | Capsule, length 0.40 |
| foot.L/R | shin | (0, −0.40, 0) | Wedge/box pointing +z, 0.25 |

A small sphere at each joint gives the classic wooden-mannequin look and hides gaps when parts rotate.

### Joint limits (degrees, local Euler XYZ)

Limits keep poses anatomically believable. Each has an "unlimited" toggle for stylized poses.

| Joint | X (bend) | Y (twist) | Z (side) |
| :--- | :--- | :--- | :--- |
| neck | −40 … 50 | −70 … 70 | −35 … 35 |
| head | −30 … 30 | −20 … 20 | −20 … 20 |
| spine / chest | −30 … 45 | −35 … 35 | −25 … 25 |
| upperArm | −180 … 60 | −90 … 90 | −10 … 180 (mirrored for R) |
| forearm (elbow) | 0 … 150 | −90 … 90 | locked |
| hand (wrist) | −70 … 80 | locked | −20 … 30 |
| thigh (hip) | −120 … 30 | −45 … 45 | −20 … 80 (mirrored for R) |
| shin (knee) | 0 … 150 (opposite to elbow) | locked | locked |
| foot (ankle) | −45 … 30 | −15 … 15 | −20 … 20 |

---

## Implementation

### New files

```
src/lib/objects/puppet/
  rig-definition.ts   # joint table above: names, parents, offsets, shapes, limits, mirror pairs
  puppet-builder.ts   # createPuppet(): builds Bone hierarchy + part meshes (overlay-ready)
  pose.ts             # getPose / applyPose / resetPose / mirrorPose / clampToLimits
  pose-presets.ts     # named poses (stand, T-pose, A-pose, walk, run, sit, kneel, reach, contrapposto)
src/lib/transforms/
  pose-controls.ts    # joint sub-selection + gizmo on a bone + limit clamping
src/lib/components/panels/
  PosePanel.svelte    # joint rotation scrubbers, presets, mirror, reset (shown inside PropertiesPanel)
```

### Changes to existing files

| File | Change |
| :--- | :--- |
| `core/scene.ts` | Add `'puppet'` to `ObjectType`. In `raycastFromScreen`, also return the `jointName` of the hit body part (walk up the hierarchy and note the first `userData.jointName` on the way to `PerspXId`). |
| `objects/object-manager.ts` | `addPuppet(explicitId?, explicitMeta?, pose?)`, which follows `addPrimitive()` (including compact-mode replace). |
| `transforms/transform-controls.ts` | `attachToJoint(puppetId, jointName)`: rotate mode in **local** space; translate is allowed only on `pelvis`. Clamp on `objectChange`; on drag end, use the existing `commitHistory()` path. |
| `utils/serialization.ts` | `SnapshotObject.pose?: Record<string, [x, y, z, w]>` (quaternions avoid Euler-order bugs) plus `rigVersion`. In `applySceneSnapshot` and the paste/duplicate path, add a `'puppet'` branch that calls `addPuppet(...)` and then `applyPose(...)`. Undo and redo then work automatically, because history stores full snapshots. |
| `core/scene.ts` `duplicateObject` | `clone()` copies the bone hierarchy correctly. **Rule:** never cache bone references at build time. Always look joints up by traversing for `userData.jointName`, so clones and restored puppets work. |
| `components/panels/LibraryPanel.svelte` | New **Figures** accordion section with a "Mannequin" button. |
| `components/panels/ScenePanel.svelte` / `PropertiesPanel.svelte` | Icon for the `'puppet'` type. When a joint is sub-selected, show `PosePanel`. |
| `components/ui/OverlaysDropdown.svelte` + `+page.svelte` | New **Skeleton** overlay: `SkeletonHelper` + joint dots, drawn on top (`depthTest: false`). |

### Selection model

1. **Click a puppet** to select the whole figure, as with any object. The normal gizmo moves, rotates or scales it.
2. **Click a body part of the already-selected puppet** to select that joint. The gizmo switches to rotate on the bone, and the part gets a highlight.
3. **Esc** or clicking empty space goes back up to the whole puppet, then to nothing selected.
4. **Fallback for small parts and touch:** PosePanel has a joint dropdown, and in the Skeleton overlay the joint dots are bigger hit targets.

Shortcuts (added to `stores/shortcuts.svelte.ts`): `M` mirrors the pose, `Alt+R` resets the selected joint, and `[` / `]` select the parent or child joint.

---

## Phases

### 16.1 — Static mannequin
- [ ] `rig-definition.ts` with the joint table and limits
- [ ] `puppet-builder.ts` builds bones and parts with `isBaseMesh` / edges children
- [ ] `ObjectType` `'puppet'` + `ObjectManager.addPuppet()`
- [ ] Library → Figures → Mannequin adds a figure standing on the grid
- [ ] Verify: overlays (edges, XYZ, halves, thirds, cross) and every shader look right on all parts

### 16.2 — Posing (FK)
- [ ] `raycastFromScreen` returns `jointName`
- [ ] Sub-selection of joints and highlight of the selected part
- [ ] `attachToJoint()`: local-space rotate gizmo; pelvis can also translate
- [ ] Limits clamped while dragging
- [ ] Verify: rotating the upper arm carries the forearm and hand; the elbow only bends one way

### 16.3 — Save, undo, duplicate
- [ ] `pose` + `rigVersion` in `SnapshotObject`; restore in `applySceneSnapshot` and the paste/duplicate path
- [ ] Verify: undo/redo of a joint rotation, scene save/load keeps the pose, duplicate copies the pose, delete disposes all geometry

### 16.4 — Posing UI
- [ ] `PosePanel.svelte`: X/Y/Z `ScrubInput`s within the limits, an "unlimited" toggle, Reset joint, Reset all
- [ ] Presets dropdown (`pose-presets.ts`)
- [ ] Mirror L→R / R→L (uses the mirror pairs in the rig definition)
- [ ] Skeleton overlay
- [ ] Shortcuts; check compact (mobile) layout and touch selection

### 16.5 — Later / optional
- [ ] **IK:** drag a hand or foot effector, solved with analytic two-bone IK and a pole (knee/elbow) direction; "pin feet to ground"
- [ ] **Proportions:** height, head count (7.5 / 8 / heroic 9), build (slim / average / heavy), and child; rebuild parts while keeping the pose
- [ ] Hands with posable fingers
- [ ] Smooth `SkinnedMesh` body option on the same skeleton
- [ ] Load rigged glTF characters and pose their bones with the same tools

### Tests (Playwright)
- [ ] Add a mannequin → one item appears in the Scene panel
- [ ] Rotate a joint through PosePanel → undo → the rotation is restored
- [ ] Save/load and duplicate keep the pose

---

## Open questions
1. Wooden segmented look (planned here) or a smooth body?
2. Are mitten hands OK for v1, or do you need fingers early?
3. Should IK (dragging hands and feet) move up into v1?
