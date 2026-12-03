import { Euler, MathUtils, Matrix4, Object3D, Quaternion, Vector3 } from 'three';
import { RIG_BY_NAME, type IKChain } from './rig-definition';
import { getJointMap } from './puppet-builder';
import { clampJoint } from './pose';

/**
 * Analytic two-bone IK (shoulder–elbow–wrist, hip–knee–ankle).
 *
 * The middle joint is treated as a true hinge on its local X axis, so elbows and
 * knees only ever bend the natural way and stay inside their limits:
 *  1. Keep the current bend plane (taken from the upper bone's X axis, so the
 *     elbow/knee doesn't flip while dragging).
 *  2. Place the middle joint with the law of cosines.
 *  3. Build the upper bone's world orientation from that plane and set the
 *     hinge angle on the lower bone (its twist is kept).
 *  4. Optionally keep the hand/foot's world orientation (so a planted foot stays flat).
 */

const _A = new Vector3();
const _B = new Vector3();
const _C = new Vector3();
const _d = new Vector3();
const _n = new Vector3();
const _p = new Vector3();
const _h = new Vector3();
const _y = new Vector3();
const _z = new Vector3();
const _f = new Vector3();
const _Bc = new Vector3();
const _Tc = new Vector3();
const _m = new Matrix4();
const _qw = new Quaternion();
const _qp = new Quaternion();
const _e = new Euler(0, 0, 0, 'XYZ');

export interface EffectorState {
  position: Vector3;
  quaternion: Quaternion;
}

/** World position + orientation of a joint (used to pin hands/feet). */
export function captureEffector(puppet: Object3D, jointName: string): EffectorState | null {
  const bone = getJointMap(puppet).get(jointName);
  if (!bone) return null;
  bone.updateWorldMatrix(true, false);
  return {
    position: bone.getWorldPosition(new Vector3()),
    quaternion: bone.getWorldQuaternion(new Quaternion()),
  };
}

/**
 * Solve one chain so its end joint reaches `target` (world space).
 * Returns true if the target was within reach.
 */
export function solveTwoBoneIK(
  puppet: Object3D,
  chain: IKChain,
  target: Vector3,
  endWorldQuat?: Quaternion | null
): boolean {
  const joints = getJointMap(puppet);
  const U = joints.get(chain.upper);
  const L = joints.get(chain.lower);
  const E = joints.get(chain.end);
  if (!U || !L || !E || !U.parent) return false;

  const limits = puppet.userData.limitsEnabled !== false;
  puppet.updateMatrixWorld(true);

  U.getWorldPosition(_A);
  L.getWorldPosition(_B);
  E.getWorldPosition(_C);
  const lab = _A.distanceTo(_B);
  const lcb = _B.distanceTo(_C);
  if (lab < 1e-6 || lcb < 1e-6) return false;

  _d.subVectors(target, _A);
  const dist = _d.length();
  if (dist < 1e-6) return false;
  _d.divideScalar(dist);

  // Reachable distance range, honouring the hinge's bend limit
  const hingeRange = RIG_BY_NAME[chain.lower].limits.x;
  const maxBendDeg = limits && hingeRange ? Math.max(Math.abs(hingeRange[0]), Math.abs(hingeRange[1])) : 175;
  const minInterior = Math.PI - MathUtils.degToRad(maxBendDeg);
  const minDist = Math.sqrt(lab * lab + lcb * lcb - 2 * lab * lcb * Math.cos(minInterior)) + 1e-5;
  const maxDist = lab + lcb - 1e-5;
  const distC = MathUtils.clamp(dist, minDist, maxDist);
  const reached = dist >= minDist && dist <= lab + lcb;

  // Bend-plane normal = current hinge axis, made perpendicular to the reach direction
  _h.set(1, 0, 0).applyQuaternion(U.getWorldQuaternion(_qw));
  _n.copy(_h).addScaledVector(_d, -_h.dot(_d));
  if (_n.lengthSq() < 1e-6) {
    // Reaching straight along the hinge axis: fall back to the puppet's side axis
    _h.set(1, 0, 0).applyQuaternion(puppet.getWorldQuaternion(_qw));
    _n.copy(_h).addScaledVector(_d, -_h.dot(_d));
    if (_n.lengthSq() < 1e-6) _n.set(0, 0, 1).cross(_d);
  }
  _n.normalize();
  _p.crossVectors(_n, _d); // in-plane, perpendicular to the reach direction

  const cosA = MathUtils.clamp((lab * lab + distC * distC - lcb * lcb) / (2 * lab * distC), -1, 1);
  const sinA = Math.sqrt(1 - cosA * cosA);
  _Tc.copy(_A).addScaledVector(_d, distC);

  // Two candidate elbow/knee positions; keep the one the hinge can actually bend toward
  let bestScore = -Infinity;
  let bestSign = 1;
  for (const s of [1, -1]) {
    _Bc.copy(_A).addScaledVector(_d, lab * cosA).addScaledVector(_p, s * lab * sinA);
    _y.subVectors(_A, _Bc).normalize();
    _z.crossVectors(_n, _y);
    _f.subVectors(_Tc, _Bc).normalize();
    const score = chain.hingeSign === -1 ? _f.dot(_z) : -_f.dot(_z);
    if (score > bestScore) {
      bestScore = score;
      bestSign = s;
    }
  }
  _Bc.copy(_A).addScaledVector(_d, lab * cosA).addScaledVector(_p, bestSign * lab * sinA);
  _y.subVectors(_A, _Bc).normalize();
  _z.crossVectors(_n, _y);

  // Upper bone: local -Y points at the middle joint, local X is the hinge axis
  _m.makeBasis(_n, _y, _z);
  _qw.setFromRotationMatrix(_m);
  U.parent.getWorldQuaternion(_qp);
  U.quaternion.copy(_qp.invert().multiply(_qw));

  // Lower bone: hinge angle on X, keep its twist
  const cosB = MathUtils.clamp((lab * lab + lcb * lcb - distC * distC) / (2 * lab * lcb), -1, 1);
  const bend = Math.PI - Math.acos(cosB);
  _e.setFromQuaternion(L.quaternion, 'XYZ');
  _e.set(chain.hingeSign * bend, _e.y, 0, 'XYZ');
  L.quaternion.setFromEuler(_e);

  U.updateWorldMatrix(false, true);

  // End effector keeps its world orientation (planted foot / steady hand)
  if (endWorldQuat) {
    L.getWorldQuaternion(_qp);
    E.quaternion.copy(_qp.invert().multiply(endWorldQuat));
    clampJoint(E, limits);
    E.updateWorldMatrix(false, true);
  }

  return reached;
}
