import {
  Vector3,
  Group,
  BufferGeometry,
  LineSegments,
  LineBasicMaterial,
  Float32BufferAttribute,
  PerspectiveCamera,
  Camera,
  Box3
} from 'three';
import type { Object3D } from 'three';

export interface VpPositions {
  x: number; // 0-1
  y: number; // 0-1
}

/**
 * Visualizes vanishing points by drawing lines from an object's corners
 * extending to the vanishing points on the screen.
 */
export class VanishingPointHelper {
  public readonly group: Group;
  private lines: LineSegments;

  constructor() {
    this.group = new Group();
    this.group.name = '_PerspX_vanishing';

    const geometry = new BufferGeometry();
    geometry.setAttribute('position', new Float32BufferAttribute([], 3));
    
    // Use vertex colors to color-code lines to their VP
    geometry.setAttribute('color', new Float32BufferAttribute([], 3));

    const lineMat = new LineBasicMaterial({
      vertexColors: true,
      transparent: true,
      opacity: 0.4,
      depthTest: true, // Allow depth occlusion
    });

    this.lines = new LineSegments(geometry, lineMat);
    this.group.add(this.lines);
  }

  /**
   * Update vanishing lines for a list of objects and vanishing points.
   */
  updateForObjects(
    objects: Object3D[],
    camera: Camera,
    vps: VpPositions[]
  ): void {
    if (objects.length === 0 || vps.length === 0) {
      this.clear();
      return;
    }

    const vertices: number[] = [];
    const colors: number[] = [];

    const vpColors = [
      new Vector3(1, 0.3, 0.3), // Red for VP1
      new Vector3(0.3, 1, 0.3), // Green for VP2
      new Vector3(0.3, 0.3, 1), // Blue for VP3
    ];

    const box = new Box3();
    const corner = new Vector3();
    const vp3D = new Vector3();

    for (const obj of objects) {
      // Get world bounding box
      box.setFromObject(obj, true);
      if (box.isEmpty()) continue;

      const min = box.min;
      const max = box.max;

      // 8 corners of the bounding box
      const corners = [
        new Vector3(min.x, min.y, min.z),
        new Vector3(max.x, min.y, min.z),
        new Vector3(min.x, max.y, min.z),
        new Vector3(max.x, max.y, min.z),
        new Vector3(min.x, min.y, max.z),
        new Vector3(max.x, min.y, max.z),
        new Vector3(min.x, max.y, max.z),
        new Vector3(max.x, max.y, max.z),
      ];

      for (let i = 0; i < vps.length; i++) {
        const vp = vps[i];
        const color = vpColors[i % vpColors.length];
        
        // Unproject the VP to a point far away
        const ndcX = vp.x * 2 - 1;
        const ndcY = -(vp.y * 2 - 1);
        vp3D.set(ndcX, ndcY, 0.99).unproject(camera);

        for (const c of corners) {
          vertices.push(c.x, c.y, c.z);
          vertices.push(vp3D.x, vp3D.y, vp3D.z);
          colors.push(color.x, color.y, color.z);
          colors.push(color.x, color.y, color.z);
        }
      }
    }

    this.lines.geometry.setAttribute('position', new Float32BufferAttribute(vertices, 3));
    this.lines.geometry.setAttribute('color', new Float32BufferAttribute(colors, 3));
    this.lines.geometry.setDrawRange(0, vertices.length / 3);
  }

  clear(): void {
    this.lines.geometry.setDrawRange(0, 0);
  }

  dispose(): void {
    this.clear();
    this.lines.geometry.dispose();
    (this.lines.material as LineBasicMaterial).dispose();
    this.group.remove(this.lines);
  }
}
