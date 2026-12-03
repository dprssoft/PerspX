import { Color, MathUtils, Object3D, Quaternion, Scene, SkeletonHelper } from 'three';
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
  getJointDegrees,
  mirrorPose,
  resetJoint,
  setJointDegrees,
} from './pose';
import { captureEffector, solveTwoBoneIK, type EffectorState } from './ik';
import { HAND_PRESETS, POSE_PRESETS } from './pose-presets';

const HIGHLIGHT = 0x2f6fe0;

/**
 * Joint-level posing for puppets.
 *
 * - The puppet stays the selected scene object; the posed joint is a sub-selection.
 * - Rotate mode (and scale, which makes no sense for a joint) rotates the joint, clamped to its limits.
 * - Move mode on a hand or foot drags it with IK; on the hips it moves the body
 *   (feet stay planted when "pin feet" is on).
 * - Undo/redo comes for free: TransformSystem commits history when a drag ends,
 *   and the pose is part of every scene snapshot.
 */
export class PoseSystem {
  private active: PoseSelection | null = null;
  private ikTarget = new Object3D();
  private drag: { endQuat: Quaternion | null; feet: { L: EffectorState | null; R: EffectorState | null } | null } | null = null;
  private savedSpace: 'world' | 'local' | null = null;
  private helpers = new Map<string, SkeletonHelper>();
  private skeletonVisible = false;
  private highlighted: Array<{ emissive?: Color }> = [];
  private pinFeet = true;
  private unsubscribers: Array<() => void> = [];
  public onDirty: (() => void) | null = null;

  constructor(
    private sceneManager: SceneManager,
    private transformSystem: TransformSystem,
    private overlayScene: Scene
  ) {
    this.ikTarget.name = '_PerspX_ik_target';
    sceneManager.scene.add(this.ikTarget);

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

    if (mode === 'translate' && IK_CHAINS[joint]) {
      this.snapIkTarget(bone);
      controls.setMode('translate');
      controls.attach(this.ikTarget);
    } else if (mode === 'translate' && joint === 'pelvis') {
      controls.setMode('translate');
      controls.attach(bone);
    } else {
      controls.setMode('rotate');
      controls.attach(bone);
    }
    // (TransformControls has no `visible` of its own; its helper object carries it)
    controls.getHelper().visible = mode !== 'select';
    controls.enabled = mode !== 'select';
    return true;
  }

  private snapIkTarget(bone: Object3D): void {
    bone.updateWorldMatrix(true, false);
    bone.getWorldPosition(this.ikTarget.position);
    this.ikTarget.quaternion.identity();
    this.ikTarget.updateMatrixWorld(true);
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
    const joint = this.active.joint;
    const controls = this.transformSystem.controls;

    if (event.value) {
      const isFootIK = controls.object === this.ikTarget && joint.startsWith('foot.');
      this.drag = {
        // Feet keep their world orientation (stay flat on the ground); hands follow the forearm.
        endQuat: isFootIK ? captureEffector(puppet, joint)?.quaternion ?? null : null,
        feet:
          joint === 'pelvis' && this.pinFeet
            ? { L: captureEffector(puppet, 'foot.L'), R: captureEffector(puppet, 'foot.R') }
            : null,
      };
    } else {
      this.drag = null;
      // If the hand/foot couldn't reach, put the handle back on it
      if (controls.object === this.ikTarget) {
        const bone = getJoint(puppet, joint);
        if (bone) this.snapIkTarget(bone);
      }
    }
  };

  private onObjectChange = () => {
    if (!this.active || !this.transformSystem.controls.dragging) return;
    const puppet = this.getPuppet(this.active.puppetId);
    if (!puppet) return;
    const joint = this.active.joint;
    const controls = this.transformSystem.controls;

    if (controls.object === this.ikTarget) {
      const chain = IK_CHAINS[joint];
      if (chain) solveTwoBoneIK(puppet, chain, this.ikTarget.position, this.drag?.endQuat ?? null);
    } else if (controls.object) {
      if (controls.mode === 'rotate') clampJoint(controls.object, puppet.userData.limitsEnabled !== false);
      if (joint === 'pelvis') this.solvePinnedFeet(puppet, this.drag?.feet ?? null);
    }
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
    this.sceneManager.scene.remove(this.ikTarget);
  }
}
