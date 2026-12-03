import {
  Box3,
  Color,
  Euler,
  MathUtils,
  Object3D,
  Plane,
  Quaternion,
  Raycaster,
  Scene,
  SkeletonHelper,
  Vector3,
  type Camera,
  type Vector2,
} from 'three';
import type { SceneManager } from '$lib/core/scene';
import type { TransformSystem } from '$lib/transforms/transform-controls';
import { commitHistory, isHistoryRestoring } from '$lib/stores/history';
import { poseStore, type PoseSelection } from '$lib/stores/pose';
import { uiStore } from '$lib/stores/ui';
import { matchShortcut } from '$lib/stores/shortcuts.svelte';
import { IK_CHAINS, RIG_BY_NAME, getChildren } from './rig-definition';
import { getJoint, getPartsOfJoint, isPuppet } from './puppet-builder';
import {
  applyPoseDegrees,
  clampAllJoints,
  clampJoint,
  flipPose,
  isWithinLimits,
  getJointDegrees,
  mirrorPose,
  resetJoint,
  setJointDegrees,
} from './pose';
import { captureEffector, solveTwoBoneIK, type EffectorState } from './ik';
import { HAND_PRESETS, POSE_PRESETS } from './pose-presets';

const HIGHLIGHT = 0x2f6fe0;

function descendantJoints(name: string): string[] {
  const out: string[] = [];
  for (const c of getChildren(name)) out.push(c, ...descendantJoints(c));
  return out;
}
const HOVER = 0x1d3a6b;
const JOINT_GIZMO_SIZE = 0.6;

type PartDrag = {
  puppetId: string;
  joint: string;
  kind: 'ik' | 'hips' | 'hinge' | 'ball';
  /** Camera-facing plane through the grabbed point; the mouse moves on it. */
  plane: Plane;
  grab: Vector3;
  /** Point on the part that follows the mouse (for swinging a part around its joint). */
  lever: Vector3;
  pivot: Vector3;
  startWorldQuat: Quaternion;
  parentWorldQuat: Quaternion;
  hingeAxisWorld: Vector3;
  hingeIndex: 0 | 2;
  startEuler: Euler;
  startTarget: Vector3;
  endQuat: Quaternion | null;
  feet: { L: EffectorState | null; R: EffectorState | null } | null;
  /**
   * Elbow / knee: the upper arm / thigh it hangs from. Its twist about its own axis is
   * turned so the hinge can bend toward wherever the part is dragged, like a real
   * shoulder or hip rotating.
   */
  twistParent: {
    name: string;
    startLocal: Quaternion;
    startWorld: Quaternion;
    parentWorld: Quaternion;
    /** Unit vector along the upper bone, shoulder → elbow (unchanged by twisting). */
    axis: Vector3;
    hingeSign: 1 | -1;
  } | null;
  moved: boolean;
};

/**
 * Joint-level posing for puppets.
 *
 * - The puppet stays the selected scene object; the posed joint is a sub-selection.
 * - Body parts are posed by pressing and dragging them (see "Direct manipulation").
 * - The Rotate tool adds small rings on the selected joint for exact angles and twist,
 *   clamped to the joint's limits.
 * - Undo/redo comes for free: TransformSystem commits history when a drag ends,
 *   and the pose is part of every scene snapshot.
 */
export class PoseSystem {
  private active: PoseSelection | null = null;
  /** Rotate-gizmo drag on the hips: feet to keep planted. */
  private drag: { feet: { L: EffectorState | null; R: EffectorState | null } | null } | null = null;
  private savedSpace: 'world' | 'local' | null = null;
  private savedGizmoSize = 1;
  private helpers = new Map<string, SkeletonHelper>();
  private skeletonVisible = false;
  private highlighted: Array<{ emissive?: Color }> = [];
  private pinFeet = true;
  private partDrag: PartDrag | null = null;
  private hoverMats: Array<{ emissive?: Color }> = [];
  private hoverKey: string | null = null;
  private raycaster = new Raycaster();
  private unsubscribers: Array<() => void> = [];
  public onDirty: (() => void) | null = null;

  constructor(
    private sceneManager: SceneManager,
    private transformSystem: TransformSystem,
    private overlayScene: Scene
  ) {
    transformSystem.jointAttachHook = (id) => this.attachIfActive(id);
    transformSystem.cancelHook = () => {
      if (!this.active) return false;
      this.clearJoint();
      return true;
    };

    const controls = transformSystem.controls;
    controls.addEventListener('objectChange', this.onObjectChange);
    controls.addEventListener('dragging-changed', this.onDraggingChanged as any);

    sceneManager.on('selection-changed', this.onSelectionChanged);
    sceneManager.on('object-added', this.onObjectAdded);
    sceneManager.on('object-removed', this.onObjectRemoved);
    sceneManager.on('object-updated', this.onObjectUpdated);
    sceneManager.on('group-changed', this.onObjectUpdated);

    this.unsubscribers.push(
      uiStore.subscribe((s) => {
        this.skeletonVisible = !!s.overlays.skeleton;
        this.updateHelpersVisibility();
      }),
      poseStore.subscribe((s) => {
        this.pinFeet = s.pinFeet;
      })
    );

    for (const { id, object } of sceneManager.getAllObjects()) {
      if (isPuppet(object)) this.addHelper(id, object);
    }

    window.addEventListener('keydown', this.onKeyDown);
  }

  // ── Selection ─────────────────────────────────────────────────────────────

  getActive(): PoseSelection | null {
    return this.active;
  }

  getPuppet(id: string): Object3D | null {
    const obj = this.sceneManager.getObject(id);
    return isPuppet(obj) ? obj! : null;
  }

  /** Handle a click on a puppet body part. Returns true if it became a joint selection. */
  handlePartClick(puppetId: string, joint: string, additive: boolean): boolean {
    if (additive) return false;
    const sel = this.sceneManager.getSelectedIds();
    if (sel.length === 1 && sel[0] === puppetId) {
      this.selectJoint(puppetId, joint);
      return true;
    }
    return false;
  }

  selectJoint(puppetId: string, joint: string): void {
    const puppet = this.getPuppet(puppetId);
    if (!puppet || !getJoint(puppet, joint)) return;

    const sel = this.sceneManager.getSelectedIds();
    if (!(sel.length === 1 && sel[0] === puppetId)) {
      this.sceneManager.select(puppetId, false);
    }

    if (!this.active) {
      this.savedSpace = this.transformSystem.controls.space as 'world' | 'local';
      this.transformSystem.setSpace('local');
      this.savedGizmoSize = this.transformSystem.controls.size;
      // The free-rotate trackball and the outer screen ring fill a big area and would
      // swallow presses on nearby body parts; the three axis rings are enough for a joint.
      this.transformSystem.controls.showXYZE = false;
      this.transformSystem.controls.showE = false;
    }
    this.active = { puppetId, joint };
    this.applyHighlight();
    poseStore.update((s) => ({ ...s, active: { puppetId, joint } }));
    this.transformSystem.attachToObject(puppetId);
    this.onDirty?.();
  }

  clearJoint(reattach = true): void {
    if (!this.active) return;
    const id = this.active.puppetId;
    this.clearHighlight();
    this.active = null;
    this.drag = null;
    poseStore.update((s) => ({ ...s, active: null }));
    if (this.savedSpace) {
      this.transformSystem.setSpace(this.savedSpace);
      this.savedSpace = null;
    }
    this.transformSystem.controls.showXYZE = true;
    this.transformSystem.controls.showE = true;
    this.transformSystem.controls.showX = true;
    this.transformSystem.controls.showY = true;
    this.transformSystem.controls.showZ = true;
    this.transformSystem.controls.setSize(this.savedGizmoSize);
    if (reattach) {
      const sel = this.sceneManager.getSelectedIds();
      if (sel.length === 1 && sel[0] === id) this.transformSystem.attachToObject(id);
    }
    this.onDirty?.();
  }

  selectRelative(which: 'parent' | 'child' | 'opposite'): void {
    const sel = this.sceneManager.getSelectedIds();
    const puppetId = this.active?.puppetId ?? (sel.length === 1 ? sel[0] : null);
    if (!puppetId || !this.getPuppet(puppetId)) return;
    if (!this.active) {
      this.selectJoint(puppetId, 'pelvis');
      return;
    }
    const def = RIG_BY_NAME[this.active.joint];
    let next: string | null | undefined = null;
    if (which === 'parent') next = def.parent;
    else if (which === 'opposite') next = def.mirror;
    else {
      const children = getChildren(def.name);
      next = children.find((c) => RIG_BY_NAME[c].part) ?? children[0];
    }
    if (next) this.selectJoint(puppetId, next);
  }

  // ── Gizmo attachment ──────────────────────────────────────────────────────

  private attachIfActive(id: string): boolean {
    if (!this.active || this.active.puppetId !== id) return false;
    const puppet = this.getPuppet(id);
    const joint = this.active.joint;
    const bone = puppet ? getJoint(puppet, joint) : undefined;
    if (!puppet || !bone) return false;

    const controls = this.transformSystem.controls;
    const mode = this.transformSystem.getMode();

    // Body parts are posed by dragging them directly. A gizmo only appears with the
    // Rotate tool (exact angles, twist), kept small so it doesn't cover other parts.
    if (mode !== 'rotate') {
      controls.detach();
      return true;
    }
    controls.setMode('rotate');
    controls.setSize(JOINT_GIZMO_SIZE);
    // Only offer rings the joint can actually turn on (a locked ring would do nothing)
    const lim = RIG_BY_NAME[joint].limits;
    controls.showX = lim.x !== null;
    controls.showY = lim.y !== null;
    controls.showZ = lim.z !== null;
    controls.attach(bone);
    controls.getHelper().visible = true;
    controls.enabled = true;
    return true;
  }

  /** Re-sync the gizmo after the pose was changed from code or the UI. */
  private refreshAttachment(): void {
    if (this.active) this.transformSystem.attachToObject(this.active.puppetId);
  }

  // ── Dragging ──────────────────────────────────────────────────────────────

  private onDraggingChanged = (event: { value: boolean }) => {
    if (!this.active) return;
    const puppet = this.getPuppet(this.active.puppetId);
    if (!puppet) return;
    const pinHips = event.value && this.active.joint === 'pelvis' && this.pinFeet;
    this.drag = event.value
      ? { feet: pinHips ? { L: captureEffector(puppet, 'foot.L'), R: captureEffector(puppet, 'foot.R') } : null }
      : null;
  };

  /** Rotate-gizmo drag on a joint: keep it inside its limits (and the feet planted for the hips). */
  private onObjectChange = () => {
    if (!this.active || !this.transformSystem.controls.dragging) return;
    const puppet = this.getPuppet(this.active.puppetId);
    const bone = this.transformSystem.controls.object;
    if (!puppet || !bone) return;
    clampJoint(bone, puppet.userData.limitsEnabled !== false);
    if (this.active.joint === 'pelvis') this.solvePinnedFeet(puppet, this.drag?.feet ?? null);
    puppet.updateMatrixWorld(true);
    this.onDirty?.();
  };

  private solvePinnedFeet(
    puppet: Object3D,
    feet: { L: EffectorState | null; R: EffectorState | null } | null
  ): void {
    if (!feet) return;
    puppet.updateMatrixWorld(true);
    for (const side of ['L', 'R'] as const) {
      const f = feet[side];
      if (f) solveTwoBoneIK(puppet, IK_CHAINS[`foot.${side}`], f.position, f.quaternion);
    }
  }

  // ── Direct manipulation: drag a body part ───────────────────────────────────
  //
  // Press on a body part to select it; drag to pose it:
  //  - hand / foot: moves it with IK (the arm or leg follows)
  //  - hips: moves the body (feet stay planted with "pin feet")
  //  - elbow, knee, knuckles: bend along their hinge
  //  - everything else: swings around its joint toward the mouse

  /** Start dragging the body part under the pointer. Returns false if there is none. */
  beginPartDrag(ndc: Vector2, camera: Camera): boolean {
    const hit = this.sceneManager.raycastFromScreen(ndc, camera);
    if (!hit?.jointName) return false;
    const meta = this.sceneManager.getMeta(hit.id);
    const puppet = this.getPuppet(hit.id);
    if (!puppet || !meta || meta.locked) return false;

    const joint = this.dragJointFor(hit.jointName);
    this.selectJoint(hit.id, joint);
    const bone = getJoint(puppet, joint);
    if (!bone?.parent) return false;
    puppet.updateMatrixWorld(true);

    const normal = camera.getWorldDirection(new Vector3());
    const grab = hit.point.clone();
    const pivot = bone.getWorldPosition(new Vector3());
    const def = RIG_BY_NAME[joint];

    let kind: PartDrag['kind'] = 'ball';
    if (IK_CHAINS[joint]) kind = 'ik';
    else if (joint === 'pelvis') kind = 'hips';
    else if (def.hinge) kind = 'hinge';

    // Grabbing right at the joint ball gives no lever arm: use the part's far end instead
    const lever = grab.distanceTo(pivot) > 0.04 ? grab.clone() : this.partTip(bone, pivot);

    const hingeIndex = def.hinge === 'z' ? 2 : 0;
    const parentWorldQuat = bone.parent.getWorldQuaternion(new Quaternion());

    // Elbow / knee: let the upper arm / thigh twist so the forearm / shin can point anywhere
    const chain = Object.values(IK_CHAINS).find((c) => c.lower === joint);
    const upperBone = chain ? getJoint(puppet, chain.upper) : undefined;
    const twistParent =
      kind === 'hinge' && chain && upperBone?.parent
        ? {
            name: chain.upper,
            startLocal: upperBone.quaternion.clone(),
            startWorld: upperBone.getWorldQuaternion(new Quaternion()),
            parentWorld: upperBone.parent.getWorldQuaternion(new Quaternion()),
            axis: pivot.clone().sub(upperBone.getWorldPosition(new Vector3())).normalize(),
            hingeSign: chain.hingeSign,
          }
        : null;
    this.partDrag = {
      puppetId: hit.id,
      joint,
      kind,
      plane: new Plane().setFromNormalAndCoplanarPoint(normal, grab),
      grab,
      lever,
      pivot,
      startWorldQuat: bone.getWorldQuaternion(new Quaternion()),
      parentWorldQuat,
      hingeAxisWorld: new Vector3(hingeIndex === 0 ? 1 : 0, 0, hingeIndex === 2 ? 1 : 0).applyQuaternion(parentWorldQuat),
      hingeIndex,
      startEuler: new Euler().setFromQuaternion(bone.quaternion, 'XYZ'),
      startTarget: pivot.clone(),
      endQuat: kind === 'ik' && joint.startsWith('foot.') ? bone.getWorldQuaternion(new Quaternion()) : null,
      feet:
        kind === 'hips' && this.pinFeet
          ? { L: captureEffector(puppet, 'foot.L'), R: captureEffector(puppet, 'foot.R') }
          : null,
      twistParent,
      moved: false,
    };
    this.clearHover();
    return true;
  }

  movePartDrag(ndc: Vector2, camera: Camera): void {
    const d = this.partDrag;
    if (!d) return;
    const puppet = this.getPuppet(d.puppetId);
    const bone = puppet ? getJoint(puppet, d.joint) : undefined;
    if (!puppet || !bone?.parent) return;

    this.raycaster.setFromCamera(ndc, camera);
    const hitPoint = this.raycaster.ray.intersectPlane(d.plane, new Vector3());
    if (!hitPoint) return;
    const delta = hitPoint.sub(d.grab);
    d.moved = true;
    const limits = puppet.userData.limitsEnabled !== false;

    if (d.kind === 'ik') {
      const target = d.startTarget.clone().add(delta);
      solveTwoBoneIK(puppet, IK_CHAINS[d.joint], target, d.endQuat);
    } else if (d.kind === 'hips') {
      const world = d.startTarget.clone().add(delta);
      bone.position.copy(bone.parent.worldToLocal(world));
      puppet.updateMatrixWorld(true);
      this.solvePinnedFeet(puppet, d.feet);
    } else {
      const from = d.lever.clone().sub(d.pivot);
      const to = d.lever.clone().add(delta).sub(d.pivot);
      if (d.kind === 'hinge' && d.twistParent && to.lengthSq() > 1e-8) {
        this.dragElbowOrKnee(puppet, bone, d, to.normalize(), limits);
      } else if (d.kind === 'hinge') {
        const axis = d.hingeAxisWorld;
        from.addScaledVector(axis, -from.dot(axis));
        to.addScaledVector(axis, -to.dot(axis));
        if (from.lengthSq() > 1e-8 && to.lengthSq() > 1e-8) {
          const angle = Math.atan2(axis.dot(new Vector3().crossVectors(from, to)), from.dot(to));
          const e = d.startEuler.clone();
          if (d.hingeIndex === 0) e.x += angle;
          else e.z += angle;
          bone.quaternion.setFromEuler(e);
        }
      } else if (from.lengthSq() > 1e-8 && to.lengthSq() > 1e-8) {
        const swing = new Quaternion().setFromUnitVectors(from.normalize(), to.normalize());
        const world = swing.multiply(d.startWorldQuat);
        bone.quaternion.copy(d.parentWorldQuat.clone().invert().multiply(world));
      }
      clampJoint(bone, limits);
    }

    puppet.updateMatrixWorld(true);
    this.onDirty?.();
  }

  /**
   * Point a forearm / shin along `dir` (world): twist the upper bone about its own axis
   * so the bend plane contains `dir` (as far as its limits allow), then set the hinge.
   */
  private dragElbowOrKnee(
    puppet: Object3D,
    bone: Object3D,
    d: PartDrag,
    dir: Vector3,
    limits: boolean
  ): void {
    const t = d.twistParent!;
    const upper = getJoint(puppet, t.name);
    if (!upper) return;
    const u = t.axis;
    const sign = t.hingeSign;

    // Direction the hinge must bend toward, in the plane perpendicular to the upper bone
    const perp = dir.clone().addScaledVector(u, -u.dot(dir));
    const applyTwist = (angle: number) => {
      const q = new Quaternion().setFromAxisAngle(u, angle).multiply(t.startWorld);
      upper.quaternion.copy(t.parentWorld.clone().invert().multiply(q));
    };

    if (perp.lengthSq() > 1e-4) {
      perp.normalize();
      // Elbows bend toward the upper bone's +Z, knees toward its -Z
      const want = sign === -1 ? perp : perp.clone().negate();
      const zNow = new Vector3(0, 0, 1).applyQuaternion(t.startWorld);
      const full = Math.atan2(u.dot(new Vector3().crossVectors(zNow, want)), zNow.dot(want));

      // Twist as far as the shoulder / hip allows (binary search on the twist amount)
      let f = 1;
      if (limits) {
        applyTwist(full);
        if (!isWithinLimits(t.name, upper.quaternion)) {
          let lo = 0;
          let hi = 1;
          for (let i = 0; i < 10; i++) {
            const mid = (lo + hi) / 2;
            applyTwist(full * mid);
            if (isWithinLimits(t.name, upper.quaternion)) lo = mid;
            else hi = mid;
          }
          f = lo;
        }
      }
      applyTwist(full * f);
    } else {
      upper.quaternion.copy(t.startLocal);
    }
    upper.updateWorldMatrix(true, false);

    // Hinge angle in the (possibly only partly) twisted bend plane
    const zUpper = new Vector3(0, 0, 1).applyQuaternion(upper.getWorldQuaternion(new Quaternion()));
    const s = dir.dot(sign === -1 ? zUpper : zUpper.negate());
    let bend = Math.atan2(s, dir.dot(u));
    const range = RIG_BY_NAME[d.joint].limits.x;
    if (limits && range) {
      const max = MathUtils.degToRad(Math.max(Math.abs(range[0]), Math.abs(range[1])));
      bend = MathUtils.clamp(bend, 0, max);
    }
    const e = d.startEuler.clone();
    e.x = sign * bend;
    bone.quaternion.setFromEuler(e);
    clampJoint(bone, limits);
  }

  endPartDrag(): void {
    const d = this.partDrag;
    this.partDrag = null;
    if (!d) return;
    this.refreshAttachment();
    if (d.moved) commitHistory(this.sceneManager);
    this.onDirty?.();
  }

  isPartDragging(): boolean {
    return this.partDrag !== null;
  }

  /** Tint the body part under the pointer. Returns true if the pointer is over one. */
  hoverPart(ndc: Vector2 | null, camera: Camera): boolean {
    const hit = ndc ? this.sceneManager.raycastFromScreen(ndc, camera) : null;
    const meta = hit ? this.sceneManager.getMeta(hit.id) : undefined;
    if (!hit?.jointName || !meta || meta.locked) {
      this.clearHover();
      return false;
    }
    const joint = this.dragJointFor(hit.jointName);
    const key = `${hit.id}:${joint}`;
    if (key === this.hoverKey) return true;
    this.clearHover();
    this.hoverKey = key;
    const puppet = this.getPuppet(hit.id);
    if (puppet) {
      // Tint everything that will move with this part (just the hips box for the hips,
      // since the legs stay planted)
      const joints = joint === 'pelvis' ? [joint] : [joint, ...descendantJoints(joint)];
      for (const part of joints.flatMap((j) => getPartsOfJoint(puppet, j))) {
        for (const child of part.children) {
          const mat = (child as any).material;
          if (child.userData.isBaseMesh && mat?.emissive && !this.highlighted.includes(mat)) {
            mat.emissive.setHex(HOVER);
            this.hoverMats.push(mat);
          }
        }
      }
    }
    this.onDirty?.();
    return true;
  }

  private clearHover(): void {
    if (!this.hoverKey) return;
    for (const mat of this.hoverMats) {
      mat.emissive?.setHex(this.highlighted.includes(mat) ? HIGHLIGHT : 0x000000);
    }
    this.hoverMats = [];
    this.hoverKey = null;
    this.onDirty?.();
  }

  /**
   * Which joint a press on `joint` should drive. With the Rotate tool every part is
   * itself (for precise ring rotation); otherwise grabbing a finger or thumb moves the
   * whole hand, and grabbing the head bends the neck (the head alone has little range).
   */
  private dragJointFor(joint: string): string {
    if (this.transformSystem.getMode() === 'rotate') return joint;
    const side = RIG_BY_NAME[joint]?.side;
    if ((joint.startsWith('fingers.') || joint.startsWith('thumb.')) && side) return `hand.${side}`;
    if (joint === 'head') return 'neck';
    return joint;
  }

  /** World point at the far end of a part (its child joint, or the middle of its shape). */
  private partTip(bone: Object3D, pivot: Vector3): Vector3 {
    const childBone = bone.children.find((c) => c.userData.jointName && RIG_BY_NAME[c.userData.jointName]?.part);
    if (childBone) return childBone.getWorldPosition(new Vector3());
    const part = bone.children.find((c) => c.userData.isPuppetPart && !c.userData.isJointBall);
    if (part) {
      const c = new Box3().setFromObject(part).getCenter(new Vector3());
      if (c.distanceTo(pivot) > 1e-4) return c;
    }
    return pivot.clone().add(new Vector3(0, -0.1, 0));
  }

  // ── Actions for the pose panel ────────────────────────────────────────────

  private withPuppet(fn: (puppet: Object3D) => void, commit = true): void {
    const id = this.active?.puppetId ?? this.sceneManager.getSelectedIds()[0];
    const puppet = id ? this.getPuppet(id) : null;
    if (!puppet) return;
    fn(puppet);
    puppet.updateMatrixWorld(true);
    this.refreshAttachment();
    this.onDirty?.();
    if (commit) commitHistory(this.sceneManager);
  }

  getJointDegrees(): [number, number, number] | null {
    if (!this.active) return null;
    const puppet = this.getPuppet(this.active.puppetId);
    const bone = puppet ? getJoint(puppet, this.active.joint) : undefined;
    return bone ? getJointDegrees(bone) : null;
  }

  /** Set one axis of the active joint (live, while scrubbing). Call commit() when done. */
  setJointAxis(axis: 0 | 1 | 2, degrees: number): void {
    if (!this.active) return;
    const joint = this.active.joint;
    this.withPuppet((puppet) => {
      const bone = getJoint(puppet, joint);
      if (!bone) return;
      const feet =
        joint === 'pelvis' && this.pinFeet
          ? { L: captureEffector(puppet, 'foot.L'), R: captureEffector(puppet, 'foot.R') }
          : null;
      // Clamp the typed/scrubbed value itself: going through a rotation first would
      // wrap e.g. -200° to +160° and then clamp it to the wrong end of the range.
      const range = RIG_BY_NAME[joint].limits[(['x', 'y', 'z'] as const)[axis]];
      if (range === null) return;
      let value = MathUtils.euclideanModulo(degrees + 180, 360) - 180;
      if (puppet.userData.limitsEnabled !== false) value = MathUtils.clamp(degrees, range[0], range[1]);
      const deg = getJointDegrees(bone);
      deg[axis] = value;
      setJointDegrees(bone, deg);
      clampJoint(bone, puppet.userData.limitsEnabled !== false);
      if (feet) this.solvePinnedFeet(puppet, feet);
    }, false);
  }

  commit(): void {
    commitHistory(this.sceneManager);
  }

  resetActiveJoint(): void {
    if (!this.active) return;
    const joint = this.active.joint;
    this.withPuppet((puppet) => resetJoint(puppet, joint));
  }

  resetPose(): void {
    this.withPuppet((puppet) => applyPoseDegrees(puppet, { joints: {} }));
  }

  applyPreset(id: string): void {
    const preset = POSE_PRESETS.find((p) => p.id === id);
    if (preset) this.withPuppet((puppet) => applyPoseDegrees(puppet, preset.pose));
  }

  applyHandPreset(id: string): void {
    const preset = HAND_PRESETS.find((p) => p.id === id);
    if (!preset) return;
    this.withPuppet((puppet) => {
      for (const [name, deg] of Object.entries(preset.joints)) {
        const bone = getJoint(puppet, name);
        if (bone) setJointDegrees(bone, deg);
      }
    });
  }

  mirror(from: 'L' | 'R'): void {
    this.withPuppet((puppet) => mirrorPose(puppet, from));
  }

  flip(): void {
    this.withPuppet((puppet) => flipPose(puppet));
  }

  setLimitsEnabled(enabled: boolean): void {
    this.withPuppet((puppet) => {
      puppet.userData.limitsEnabled = enabled;
      if (enabled) clampAllJoints(puppet);
    });
  }

  // ── Highlight ─────────────────────────────────────────────────────────────

  private applyHighlight(): void {
    this.clearHover();
    this.clearHighlight();
    if (!this.active) return;
    const puppet = this.getPuppet(this.active.puppetId);
    if (!puppet) return;
    for (const part of getPartsOfJoint(puppet, this.active.joint)) {
      for (const child of part.children) {
        const mat = (child as any).material;
        if (child.userData.isBaseMesh && mat?.emissive) {
          mat.emissive.setHex(HIGHLIGHT);
          this.highlighted.push(mat);
        }
      }
    }
  }

  private clearHighlight(): void {
    for (const mat of this.highlighted) mat.emissive?.setHex(0x000000);
    this.highlighted = [];
  }

  // ── Skeleton overlay ──────────────────────────────────────────────────────

  private addHelper(id: string, puppet: Object3D): void {
    this.removeHelper(id);
    const helper = new SkeletonHelper(puppet);
    helper.setColors(new Color(0xffd43b), new Color(0xff922b));
    helper.name = '_PerspX_skeleton';
    this.overlayScene.add(helper);
    this.helpers.set(id, helper);
    this.updateHelpersVisibility();
  }

  private removeHelper(id: string): void {
    const helper = this.helpers.get(id);
    if (!helper) return;
    this.overlayScene.remove(helper);
    helper.dispose();
    this.helpers.delete(id);
  }

  private updateHelpersVisibility(): void {
    for (const [id, helper] of this.helpers) {
      const obj = this.sceneManager.getObject(id);
      const meta = this.sceneManager.getMeta(id);
      helper.visible = this.skeletonVisible && !!obj && obj.visible !== false && meta?.visible !== false;
    }
    this.onDirty?.();
  }

  // ── Scene events ──────────────────────────────────────────────────────────

  private onSelectionChanged = () => {
    if (!this.active) return;
    // During undo/redo the selection is cleared and restored; check once it settles
    if (isHistoryRestoring()) {
      queueMicrotask(() => this.validateActive());
      return;
    }
    this.validateActive();
  };

  private validateActive(): void {
    if (!this.active) return;
    const sel = this.sceneManager.getSelectedIds();
    const puppet = this.getPuppet(this.active.puppetId);
    const stillValid =
      sel.length === 1 && sel[0] === this.active.puppetId && !!puppet && !!getJoint(puppet, this.active.joint);
    if (!stillValid) {
      this.clearJoint(false);
    } else {
      // The puppet may have been rebuilt (undo of a delete): re-apply highlight and gizmo
      this.applyHighlight();
      this.refreshAttachment();
    }
  }

  private onObjectAdded = (data: { id: string; object: Object3D }) => {
    if (isPuppet(data.object)) this.addHelper(data.id, data.object);
  };

  private onObjectRemoved = (data: { id: string }) => {
    this.removeHelper(data.id);
    if (this.active?.puppetId === data.id && !isHistoryRestoring()) this.clearJoint(false);
  };

  private onObjectUpdated = () => {
    this.updateHelpersVisibility();
  };

  // ── Keyboard ──────────────────────────────────────────────────────────────

  private onKeyDown = (e: KeyboardEvent) => {
    if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
    const sel = this.sceneManager.getSelectedIds();
    if (sel.length !== 1 || !this.getPuppet(sel[0])) return;

    if (matchShortcut(e, 'pose_mirror')) {
      e.preventDefault();
      const side = this.active ? RIG_BY_NAME[this.active.joint].side : 'C';
      if (side === 'C') this.flip();
      else this.mirror(side);
    } else if (matchShortcut(e, 'pose_parent')) {
      e.preventDefault();
      this.selectRelative('parent');
    } else if (matchShortcut(e, 'pose_child')) {
      e.preventDefault();
      this.selectRelative('child');
    } else if (matchShortcut(e, 'pose_opposite')) {
      e.preventDefault();
      this.selectRelative('opposite');
    } else if (matchShortcut(e, 'pose_reset_joint')) {
      e.preventDefault();
      this.resetActiveJoint();
    }
  };

  dispose(): void {
    window.removeEventListener('keydown', this.onKeyDown);
    const controls = this.transformSystem.controls;
    controls.removeEventListener('objectChange', this.onObjectChange);
    controls.removeEventListener('dragging-changed', this.onDraggingChanged as any);
    this.sceneManager.off('selection-changed', this.onSelectionChanged);
    this.sceneManager.off('object-added', this.onObjectAdded);
    this.sceneManager.off('object-removed', this.onObjectRemoved);
    this.sceneManager.off('object-updated', this.onObjectUpdated);
    this.sceneManager.off('group-changed', this.onObjectUpdated);
    for (const u of this.unsubscribers) u();
    for (const id of [...this.helpers.keys()]) this.removeHelper(id);
    this.transformSystem.jointAttachHook = null;
    this.transformSystem.cancelHook = null;
  }
}
