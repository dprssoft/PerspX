import {
  Group,
  BufferGeometry,
  LineSegments,
  LineBasicMaterial,
  Float32BufferAttribute,
  Vector3,
  Camera,
} from 'three';

export type PerspectiveMode = 'disabled' | '1pt' | '2pt' | '3pt';

export interface PerspectiveConfig {
  mode: PerspectiveMode;
  vanishingPoints: { x: number; y: number }[]; // Normalized screen coords [0, 1]
  horizonY: number; // Normalized [0, 1]
  lineCount: number;
  lineColor: number;
  lineOpacity: number;
}

export class PerspectiveGuideHelper {
  public readonly group: Group;
  private lines: LineSegments;
  private horizon: LineSegments;

  constructor() {
    this.group = new Group();
    this.group.name = '_PerspX_guides';

    // Lines
    const geometry = new BufferGeometry();
    geometry.setAttribute('position', new Float32BufferAttribute([], 3));
    this.lines = new LineSegments(
      geometry,
      new LineBasicMaterial({
        color: 0x4488ff,
        transparent: true,
        opacity: 0.35,
        depthTest: true,
      })
    );
    this.group.add(this.lines);

    // Horizon
    const horizonGeo = new BufferGeometry();
    horizonGeo.setAttribute('position', new Float32BufferAttribute([], 3));
    this.horizon = new LineSegments(
      horizonGeo,
      new LineBasicMaterial({
        color: 0xff4444,
        transparent: true,
        opacity: 0.5,
        depthTest: true,
      })
    );
    this.group.add(this.horizon);
  }

  update(config: PerspectiveConfig, camera: Camera): void {
    if (config.mode === 'disabled') {
      this.lines.geometry.setDrawRange(0, 0);
      this.horizon.geometry.setDrawRange(0, 0);
      return;
    }

    const { mode, vanishingPoints, horizonY, lineCount } = config;
    (this.lines.material as LineBasicMaterial).color.setHex(config.lineColor);
    (this.lines.material as LineBasicMaterial).opacity = config.lineOpacity;

    const vertices: number[] = [];
    const p1 = new Vector3();
    const p2 = new Vector3();

    // Helper to add a 2D line (NDC coordinates [-1, 1])
    const addNDCLine = (x1: number, y1: number, x2: number, y2: number) => {
      p1.set(x1, y1, 0.99).unproject(camera);
      p2.set(x2, y2, 0.99).unproject(camera);
      vertices.push(p1.x, p1.y, p1.z, p2.x, p2.y, p2.z);
    };

    // Draw horizon (1pt and 2pt/3pt)
    if (mode === '1pt' || mode === '2pt' || mode === '3pt') {
      const hY = -(horizonY * 2 - 1); // Flip Y to match NDC
      
      const horizonVerts: number[] = [];
      p1.set(-1, hY, 0.99).unproject(camera);
      p2.set(1, hY, 0.99).unproject(camera);
      horizonVerts.push(p1.x, p1.y, p1.z, p2.x, p2.y, p2.z);
      
      this.horizon.geometry.setAttribute('position', new Float32BufferAttribute(horizonVerts, 3));
      this.horizon.geometry.setDrawRange(0, 2);
    } else {
      this.horizon.geometry.setDrawRange(0, 0);
    }

    // Draw radiating lines
    const activeVPs = mode === '1pt' ? 1 : mode === '2pt' ? 2 : 3;
    for (let i = 0; i < activeVPs && i < vanishingPoints.length; i++) {
      const vp = vanishingPoints[i];
      const ndcX = vp.x * 2 - 1;
      const ndcY = -(vp.y * 2 - 1);

      for (let j = 0; j < lineCount; j++) {
        const angle = (j / lineCount) * Math.PI * 2;
        const dx = Math.cos(angle) * 3; // Long enough to go off-screen
        const dy = Math.sin(angle) * 3;
        addNDCLine(ndcX, ndcY, ndcX + dx, ndcY + dy);
      }
    }

    this.lines.geometry.setAttribute('position', new Float32BufferAttribute(vertices, 3));
    this.lines.geometry.setDrawRange(0, vertices.length / 3);
  }

  dispose(): void {
    this.lines.geometry.dispose();
    (this.lines.material as LineBasicMaterial).dispose();
    this.horizon.geometry.dispose();
    (this.horizon.material as LineBasicMaterial).dispose();
  }
}
