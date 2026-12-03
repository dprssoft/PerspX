import { Bone, Group, Object3D } from 'three';
import { createPrimitive } from '../primitives';
import { RIG, PUPPET_COLORS, RIG_VERSION, type JointDef } from './rig-definition';

/**
 * Build a posable mannequin.
 *
 * Structure:
 *   Group (root, registered in the scene; userData.isPuppet)
 *   └─ Bone "pelvis" (userData.jointName)
 *      ├─ Group part  (userData.isPuppetPart) ← built with createPrimitive(), so it has
 *      │               the same isBaseMesh / isDefaultEdges / isXYZEdges … children as a
 *      │               primitive and picks up overlays and shaders automatically.
 *      ├─ Group joint ball (userData.isPuppetPart, isJointBall)
 *      └─ Bone "spine" …
 *
 * Never cache bone references across operations: look joints up by name with
 * `getJoint()` so clones and restored puppets keep working.
 */
export function createPuppet(): Group {
  const root = new Group();
  root.name = 'Mannequin';
  root.userData.itemType = 'puppet';
  root.userData.isPuppet = true;
  root.userData.rigVersion = RIG_VERSION;
  root.userData.limitsEnabled = true;

  const bones = new Map<string, Bone>();

  for (const def of RIG) {
    const bone = new Bone();
    bone.name = def.name;
    bone.userData.jointName = def.name;
    bone.position.set(...def.offset);
    bone.userData.restPosition = [...def.offset];

    if (def.part) bone.add(buildPart(def));
    if (def.sphere) bone.add(buildJointBall(def.sphere));

    const parent = def.parent ? bones.get(def.parent) : root;
    if (!parent) throw new Error(`Puppet rig: parent "${def.parent}" of "${def.name}" must come first`);
    parent.add(bone);
    bones.set(def.name, bone);
  }

  root.updateMatrixWorld(true);
  return root;
}

function buildPart(def: JointDef): Object3D {
  const p = def.part!;
  let part: Object3D;
  if (p.kind === 'box') {
    const [width, height, depth] = p.size;
    part = createPrimitive('cube', { width, height, depth }, PUPPET_COLORS.part);
  } else {
    part = createPrimitive(
      'cylinder',
      {
        radiusTop: p.radiusTop,
        radiusBottom: p.radiusBottom,
        // `radius` is only read by the half/third overlays for their cap circles
        radius: (p.radiusTop + p.radiusBottom) / 2,
        height: p.length,
        segments: 20,
      },
      PUPPET_COLORS.part
    );
  }
  part.position.set(...p.center);
  part.userData.isPuppetPart = true;
  part.name = `${def.name}:part`;
  return part;
}

function buildJointBall(radius: number): Object3D {
  const ball = createPrimitive('sphere', { radius, widthSegments: 16, heightSegments: 12 }, PUPPET_COLORS.joint);
  ball.userData.isPuppetPart = true;
  ball.userData.isJointBall = true;
  ball.name = 'joint';
  return ball;
}

// ── Lookup helpers ─────────────────────────────────────────────────────────

export function isPuppet(obj: Object3D | null | undefined): boolean {
  return !!obj?.userData?.isPuppet;
}

export function getJoint(puppet: Object3D, name: string): Bone | undefined {
  let found: Bone | undefined;
  puppet.traverse((child) => {
    if (!found && child.userData.jointName === name) found = child as Bone;
  });
  return found;
}

export function getJointMap(puppet: Object3D): Map<string, Bone> {
  const map = new Map<string, Bone>();
  puppet.traverse((child) => {
    if (child.userData.jointName) map.set(child.userData.jointName, child as Bone);
  });
  return map;
}

/** Body-part containers (each looks like a primitive Group to the overlay code). */
export function getPuppetParts(puppet: Object3D): Object3D[] {
  const parts: Object3D[] = [];
  puppet.traverse((child) => {
    if (child.userData.isPuppetPart) parts.push(child);
  });
  return parts;
}

/** Parts that move with `jointName` directly (its body part and its joint ball). */
export function getPartsOfJoint(puppet: Object3D, jointName: string): Object3D[] {
  const bone = getJoint(puppet, jointName);
  if (!bone) return [];
  return bone.children.filter((c) => c.userData.isPuppetPart);
}
