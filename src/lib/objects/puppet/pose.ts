import { Euler, MathUtils, Object3D, Quaternion } from 'three';
import { RIG, RIG_BY_NAME, RIG_VERSION, type Range } from './rig-definition';
import { getJointMap } from './puppet-builder';

/** Serializable pose: local rotations of every joint + the hip position. */
export interface PuppetPose {
  rigVersion: number;
  /** Local joint rotations as quaternions [x, y, z, w]. */
  rotations: Record<string, [number, number, number, number]>;
  /** Local position of the pelvis bone. */
  pelvis: [number, number, number];
  limitsEnabled: boolean;
}

/** Preset / hand-authored pose: Euler XYZ degrees per joint, unspecified joints rest at 0. */
export interface PoseDegrees {
  joints: Record<string, [number, number, number]>;
  /** Offset added to the pelvis rest position. */
  pelvisOffset?: [number, number, number];
}

const _e = new Euler(0, 0, 0, 'XYZ');

// ── Read / write ────────────────────────────────────────────────────────────

export function getPose(puppet: Object3D): PuppetPose {
  const rotations: PuppetPose['rotations'] = {};
  let pelvis: [number, number, number] = [0, 0.95, 0];
  for (const [name, bone] of getJointMap(puppet)) {
    const q = bone.quaternion;
    rotations[name] = [q.x, q.y, q.z, q.w];
    if (name === 'pelvis') pelvis = [bone.position.x, bone.position.y, bone.position.z];
  }
  return {
    rigVersion: RIG_VERSION,
    rotations,
    pelvis,
    limitsEnabled: puppet.userData.limitsEnabled !== false,
  };
}

export function applyPose(puppet: Object3D, pose: PuppetPose | undefined | null): void {
  if (!pose) return;
  const joints = getJointMap(puppet);
  for (const [name, bone] of joints) {
    const r = pose.rotations?.[name];
    if (r) bone.quaternion.set(r[0], r[1], r[2], r[3]);
    else bone.quaternion.identity();
  }
  const pelvis = joints.get('pelvis');
  if (pelvis && pose.pelvis) pelvis.position.fromArray(pose.pelvis);
  puppet.userData.limitsEnabled = pose.limitsEnabled !== false;
  puppet.updateMatrixWorld(true);
}

export function applyPoseDegrees(puppet: Object3D, pose: PoseDegrees): void {
  const joints = getJointMap(puppet);
  for (const [name, bone] of joints) {
    const d = pose.joints[name];
    if (d) {
      _e.set(MathUtils.degToRad(d[0]), MathUtils.degToRad(d[1]), MathUtils.degToRad(d[2]), 'XYZ');
      bone.quaternion.setFromEuler(_e);
    } else {
      bone.quaternion.identity();
    }
  }
  const pelvis = joints.get('pelvis');
  if (pelvis) {
    const rest = RIG_BY_NAME.pelvis.offset;
    const off = pose.pelvisOffset ?? [0, 0, 0];
    pelvis.position.set(rest[0] + off[0], rest[1] + off[1], rest[2] + off[2]);
  }
  puppet.updateMatrixWorld(true);
}

export function resetPose(puppet: Object3D): void {
  applyPoseDegrees(puppet, { joints: {} });
}

export function resetJoint(puppet: Object3D, jointName: string): void {
  const bone = getJointMap(puppet).get(jointName);
  if (!bone) return;
  bone.quaternion.identity();
  if (jointName === 'pelvis') bone.position.fromArray(RIG_BY_NAME.pelvis.offset);
  puppet.updateMatrixWorld(true);
}

// ── Euler access for the UI ─────────────────────────────────────────────────

export function getJointDegrees(bone: Object3D): [number, number, number] {
  _e.setFromQuaternion(bone.quaternion, 'XYZ');
  return [MathUtils.radToDeg(_e.x), MathUtils.radToDeg(_e.y), MathUtils.radToDeg(_e.z)];
}

export function setJointDegrees(bone: Object3D, deg: [number, number, number]): void {
  _e.set(MathUtils.degToRad(deg[0]), MathUtils.degToRad(deg[1]), MathUtils.degToRad(deg[2]), 'XYZ');
  bone.quaternion.setFromEuler(_e);
}

// ── Limits ──────────────────────────────────────────────────────────────────

function clampAxis(rad: number, range: Range): number {
  if (range === null) return 0;
  return MathUtils.clamp(rad, MathUtils.degToRad(range[0]), MathUtils.degToRad(range[1]));
}

/**
 * Clamp a joint's local rotation to its limits. Locked axes are always held at 0
 * (even with limits off) so hinges like knees and elbows stay hinges.
 * Returns true if the rotation was changed.
 */
export function clampJoint(bone: Object3D, limitsEnabled: boolean): boolean {
  const def = RIG_BY_NAME[bone.userData.jointName];
  if (!def) return false;
  _e.setFromQuaternion(bone.quaternion, 'XYZ');
  const { x, y, z } = def.limits;
  const nx = limitsEnabled ? clampAxis(_e.x, x) : x === null ? 0 : _e.x;
  const ny = limitsEnabled ? clampAxis(_e.y, y) : y === null ? 0 : _e.y;
  const nz = limitsEnabled ? clampAxis(_e.z, z) : z === null ? 0 : _e.z;
  if (Math.abs(nx - _e.x) < 1e-6 && Math.abs(ny - _e.y) < 1e-6 && Math.abs(nz - _e.z) < 1e-6) return false;
  _e.set(nx, ny, nz, 'XYZ');
  bone.quaternion.setFromEuler(_e);
  return true;
}

/** Whether a local rotation is inside a joint's limits (locked axes must be ~0). */
export function isWithinLimits(jointName: string, q: Quaternion): boolean {
  const def = RIG_BY_NAME[jointName];
  if (!def) return true;
  _e.setFromQuaternion(q, 'XYZ');
  const ok = (rad: number, range: Range) =>
    range === null
      ? Math.abs(rad) < 1e-4
      : rad >= MathUtils.degToRad(range[0]) - 1e-6 && rad <= MathUtils.degToRad(range[1]) + 1e-6;
  return ok(_e.x, def.limits.x) && ok(_e.y, def.limits.y) && ok(_e.z, def.limits.z);
}

export function clampAllJoints(puppet: Object3D): void {
  const limits = puppet.userData.limitsEnabled !== false;
  for (const [, bone] of getJointMap(puppet)) clampJoint(bone, limits);
  puppet.updateMatrixWorld(true);
}

// ── Mirroring ───────────────────────────────────────────────────────────────
// Reflecting across the YZ plane maps a rotation quaternion (x, y, z, w) to (x, -y, -z, w).

function mirrorQuat(src: Quaternion, out: Quaternion): Quaternion {
  return out.set(src.x, -src.y, -src.z, src.w);
}

/** Copy one side's pose onto the other side. */
export function mirrorPose(puppet: Object3D, from: 'L' | 'R'): void {
  const joints = getJointMap(puppet);
  for (const def of RIG) {
    if (def.side !== from || !def.mirror) continue;
    const src = joints.get(def.name);
    const dst = joints.get(def.mirror);
    if (src && dst) mirrorQuat(src.quaternion, dst.quaternion);
  }
  puppet.updateMatrixWorld(true);
}

/** Flip the whole pose left ↔ right (centre joints are mirrored in place). */
export function flipPose(puppet: Object3D): void {
  const joints = getJointMap(puppet);
  const snapshot = new Map<string, Quaternion>();
  for (const [name, bone] of joints) snapshot.set(name, bone.quaternion.clone());
  for (const def of RIG) {
    const dst = joints.get(def.name);
    const srcName = def.side === 'C' ? def.name : def.mirror!;
    const src = snapshot.get(srcName);
    if (dst && src) mirrorQuat(src, dst.quaternion);
  }
  const pelvis = joints.get('pelvis');
  if (pelvis) pelvis.position.x = -pelvis.position.x;
  puppet.updateMatrixWorld(true);
}

export function oppositeJoint(name: string): string | undefined {
  return RIG_BY_NAME[name]?.mirror;
}
