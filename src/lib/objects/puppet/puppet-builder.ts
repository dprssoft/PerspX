import { Bone, BufferGeometry, Float32BufferAttribute, Group, Object3D, Vector3 } from 'three';
import { createPrimitive } from '../primitives';
import { RIG, PUPPET_COLORS, RIG_VERSION, type JointDef, type Vec3 } from './rig-definition';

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
  if (p.kind === 'hexa') {
    // Faceted solid: overlays work exactly like on a cube
    part = createPrimitive('cube', undefined, PUPPET_COLORS.part, hexahedronGeometry(p.corners));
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
    part.position.set(...p.center);
  }
  part.userData.isPuppetPart = true;
  part.name = `${def.name}:part`;
  return part;
}

/**
 * Six-sided solid from 8 corners (bottom face 0-3, top face 4-7), flat shaded.
 * Face winding is fixed up so normals always point outward, which also keeps
 * mirrored (right-side) parts correct.
 */
function hexahedronGeometry(corners: Vec3[]): BufferGeometry {
  const v = corners.map((c) => new Vector3(...c));
  const centroid = v.reduce((a, b) => a.add(b), new Vector3()).divideScalar(v.length);
  const faces = [
    [0, 1, 2, 3], [4, 5, 6, 7],
    [0, 1, 5, 4], [1, 2, 6, 5], [2, 3, 7, 6], [3, 0, 4, 7],
  ];
  const positions: number[] = [];
  const ab = new Vector3();
  const ac = new Vector3();
  const n = new Vector3();
  const fc = new Vector3();
  for (let [a, b, c, d] of faces) {
    ab.subVectors(v[b], v[a]);
    ac.subVectors(v[c], v[a]);
    n.crossVectors(ab, ac);
    fc.copy(v[a]).add(v[b]).add(v[c]).add(v[d]).multiplyScalar(0.25).sub(centroid);
    if (n.dot(fc) < 0) [b, d] = [d, b];
    for (const i of [a, b, c, a, c, d]) positions.push(v[i].x, v[i].y, v[i].z);
  }
  const geo = new BufferGeometry();
  geo.setAttribute('position', new Float32BufferAttribute(positions, 3));
  geo.computeVertexNormals();
  return geo;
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
