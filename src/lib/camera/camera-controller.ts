import {
  PerspectiveCamera,
  OrthographicCamera,
  Vector3,
  Spherical,
  MathUtils,
  Box3,
  Sphere,
  type Camera,
  type Object3D,
} from 'three';

export type CameraMode = 'perspective' | 'orthographic';

export interface CameraControllerOptions {
  canvas: HTMLCanvasElement;
  aspect: number;
  initialPosition?: Vector3;
  target?: Vector3;
  fov?: number;
  near?: number;
  far?: number;
  // Orbit constraints
  minDistance?: number;
  maxDistance?: number;
  minPolarAngle?: number; // radians — prevent flipping under ground
  maxPolarAngle?: number;
  // Sensitivity
  orbitSpeed?: number;
  panSpeed?: number;
  zoomSpeed?: number;
  damping?: number; // 0 = no damping, 1 = heavy damping
}

export class CameraController {
  public perspCamera: PerspectiveCamera;
  public orthoCamera: OrthographicCamera;
  public mode: CameraMode = 'perspective';
  public target = new Vector3(0, 0, 0);
  public roll = 0;

  private _enabled = true;

  get enabled(): boolean {
    return this._enabled;
  }

  set enabled(value: boolean) {
    this._enabled = value;
    if (!value) {
      // Cancel any in-progress drag so camera doesn't keep moving
      this.isDragging = false;
      this.isRightDragging = false;
    }
  }

  /** Called whenever the camera moves — use to notify the render loop it needs to re-render. */
  public onDirty: (() => void) | null = null;
  /** When set and zolly is active, scroll-wheel zoom will push FOV changes back to the store. */
  public onFovChanged: ((fov: number) => void) | null = null;
  private _zolly = false;

  /** Keep in sync with the store so onWheel can consult it. */
  set zolly(value: boolean) { this._zolly = value; }

  private spherical = new Spherical();
  private sphericalTarget = new Spherical();
  private panOffset = new Vector3();

  // Pre-allocated scratch vectors to avoid per-frame GC pressure
  private _scratchOffset = new Vector3();
  private _scratchNewPos = new Vector3();
  private _scratchOrthoOffset = new Vector3();

  private canvas: HTMLCanvasElement;
  private isDragging = false;
  private isRightDragging = false;
  private isPinching = false;
  private lastMouse = { x: 0, y: 0 };
  private lastPinchDist = 0;

  // Locks
  public lockPan = false;
  public lockOrbit = false;

  // Config
  private minDist: number;
  private maxDist: number;
  private minPolar: number;
  private maxPolar: number;
  private orbitSpeed: number;
  private panSpeed: number;
  private zoomSpeed: number;
  private damping: number;

  constructor(options: CameraControllerOptions) {
    this.canvas = options.canvas;
    const fov = options.fov ?? 50;
    const near = options.near ?? 0.1;
    const far = options.far ?? 2000;
    const aspect = options.aspect;

    // Perspective camera
    this.perspCamera = new PerspectiveCamera(fov, aspect, near, far);
    const pos = options.initialPosition ?? new Vector3(5, 4, 5);
    this.perspCamera.position.copy(pos);

    // Orthographic camera
    const frustum = 10;
    this.orthoCamera = new OrthographicCamera(
      -frustum * aspect, frustum * aspect,
      frustum, -frustum,
      near, far
    );
    this.orthoCamera.position.copy(pos);

    this.target = options.target?.clone() ?? new Vector3(0, 0, 0);

    // Constraints
    this.minDist = options.minDistance ?? 1;
    this.maxDist = options.maxDistance ?? 200;
    this.minPolar = options.minPolarAngle ?? 0.000001;
    this.maxPolar = options.maxPolarAngle ?? Math.PI - 0.000001;
    this.orbitSpeed = options.orbitSpeed ?? 0.005;
    this.panSpeed = options.panSpeed ?? 0.01;
    this.zoomSpeed = options.zoomSpeed ?? 0.1;
    this.damping = options.damping ?? 0.08;

    // Initialize spherical from position
    const offset = this.perspCamera.position.clone().sub(this.target);
    this.spherical.setFromVector3(offset);
    this.sphericalTarget.copy(this.spherical);

    this.perspCamera.lookAt(this.target);
    this.orthoCamera.lookAt(this.target);

    this.bindEvents();
  }

  get camera(): Camera {
    return this.mode === 'perspective' ? this.perspCamera : this.orthoCamera;
  }

  // --- Mode Switching ---

  setMode(mode: CameraMode): void {
    this.mode = mode;
    this.syncCameras();
    this.onDirty?.();
  }

  toggleMode(): CameraMode {
    this.setMode(this.mode === 'perspective' ? 'orthographic' : 'perspective');
    return this.mode;
  }

  // --- FOV Control ---

  setFOV(fov: number, zolly: boolean = false): void {
    if (this.mode !== 'perspective') return;
    fov = MathUtils.clamp(fov, 1, 179);
    
    if (zolly && this.perspCamera.fov !== fov) {
      // Use the INTENDED final radius (sphericalTarget), not perspCamera.position which is
      // mid-damping and will be inconsistent if the user is simultaneously scrolling.
      const currentDistance = this.sphericalTarget.radius;
      const currentHeight = 2 * currentDistance * Math.tan(MathUtils.degToRad(this.perspCamera.fov) / 2);
      
      // Calculate new distance to maintain that height at new FOV
      const newDistance = currentHeight / (2 * Math.tan(MathUtils.degToRad(fov) / 2));
      
      // Only update spherical targets — let update() apply the position next frame.
      // Do NOT directly set perspCamera.position here; that fights the damping system.
      this.spherical.radius = newDistance;
      this.sphericalTarget.radius = newDistance;
    }

    this.perspCamera.fov = fov;
    this.perspCamera.updateProjectionMatrix();
    this.onDirty?.();
  }

  getFOV(): number {
    return this.perspCamera.fov;
  }

  // --- Roll Control ---

  setRoll(roll: number): void {
    if (this.roll === roll) return;
    this.roll = roll;
    this.onDirty?.();
  }

  getRoll(): number {
    return this.roll;
  }

  // --- Presets ---

  applyState(position: Vector3, target: Vector3): void {
    this.target.copy(target);
    this.panOffset.set(0, 0, 0);

    // Compute new spherical coordinates from the new position and target
    const offset = position.clone().sub(target);
    this.spherical.setFromVector3(offset);
    this.sphericalTarget.copy(this.spherical);
    // Explicitly dirty — spherical == sphericalTarget so isMoving() won't catch this
    this.onDirty?.();
  }

  // --- Focus / Frame Object ---

  focusOn(object: Object3D, padding: number = 1.5): void {
    // Compute world-space bounding box of the object (incl. all descendants)
    const box = new Box3().setFromObject(object);

    // If box is empty (e.g. a helper with no geometry), fall back to world pos
    if (box.isEmpty()) {
      const worldPos = new Vector3();
      object.getWorldPosition(worldPos);
      box.setFromCenterAndSize(worldPos, new Vector3(0.5, 0.5, 0.5));
    }

    const sphere = new Sphere();
    box.getBoundingSphere(sphere);

    const center = sphere.center.clone();
    const radius = Math.max(sphere.radius, 0.01); // guard against zero-size

    // Keep the current orbit angle, just adjust distance and target
    this.target.copy(center);
    this.panOffset.set(0, 0, 0);

    if (this.mode === 'perspective') {
      const fovRad = MathUtils.degToRad(this.perspCamera.fov);
      const distance = (radius / Math.sin(fovRad / 2)) * padding;
      this.sphericalTarget.radius = MathUtils.clamp(distance, this.minDist, this.maxDist);
    } else {
      // For orthographic, adjust frustum size instead of distance
      const frustum = radius * padding;
      const aspect = this.perspCamera.aspect;
      this.orthoCamera.left   = -frustum * aspect;
      this.orthoCamera.right  =  frustum * aspect;
      this.orthoCamera.top    =  frustum;
      this.orthoCamera.bottom = -frustum;
      this.orthoCamera.updateProjectionMatrix();
      // Also pull camera back slightly so the object isn't clipped
      this.sphericalTarget.radius = MathUtils.clamp(radius * padding * 4, this.minDist, this.maxDist);
    }
    this.onDirty?.();
  }

  // --- Update (call each frame) ---

  update(): void {
    // Check if the camera is still settling (spherical values differ from targets)
    const isMoving =
      Math.abs(this.sphericalTarget.phi   - this.spherical.phi)    > 0.00001 ||
      Math.abs(this.sphericalTarget.theta - this.spherical.theta)  > 0.00001 ||
      Math.abs(this.sphericalTarget.radius- this.spherical.radius) > 0.00001 ||
      this.panOffset.lengthSq() > 0.000001;

    if (isMoving) this.onDirty?.();

    // Smooth interpolation (damping)
    this.spherical.phi += (this.sphericalTarget.phi - this.spherical.phi) * this.damping;
    this.spherical.theta += (this.sphericalTarget.theta - this.spherical.theta) * this.damping;
    this.spherical.radius += (this.sphericalTarget.radius - this.spherical.radius) * this.damping;

    // Clamp
    this.spherical.phi = MathUtils.clamp(this.spherical.phi, this.minPolar, this.maxPolar);
    this.spherical.radius = MathUtils.clamp(this.spherical.radius, this.minDist, this.maxDist);

    // Apply pan offset with damping
    this.target.add(this.panOffset.multiplyScalar(this.damping));
    this.panOffset.set(0, 0, 0);

    // Update camera position from spherical (reuse pre-allocated vectors — no GC)
    this._scratchOffset.setFromSpherical(this.spherical);
    this._scratchNewPos.copy(this.target).add(this._scratchOffset);

    this.perspCamera.position.copy(this._scratchNewPos);
    this.perspCamera.lookAt(this.target);
    if (this.roll !== 0) {
      this.perspCamera.rotateZ(this.roll * MathUtils.DEG2RAD);
    }

    // For orthographic camera, keep the position far away (at maxDist) so it doesn't clip geometry
    this._scratchOrthoOffset.copy(this._scratchOffset).normalize().multiplyScalar(this.maxDist);
    this._scratchNewPos.copy(this.target).add(this._scratchOrthoOffset);

    this.orthoCamera.position.copy(this._scratchNewPos);
    this.orthoCamera.lookAt(this.target);
    if (this.roll !== 0) {
      this.orthoCamera.rotateZ(this.roll * MathUtils.DEG2RAD);
    }

    // Dynamically update the ortho frustum based on the radius for zooming
    const frustum = this.spherical.radius * 0.5;
    const aspect = this.perspCamera.aspect;
    this.orthoCamera.left = -frustum * aspect;
    this.orthoCamera.right = frustum * aspect;
    this.orthoCamera.top = frustum;
    this.orthoCamera.bottom = -frustum;
    this.orthoCamera.updateProjectionMatrix();
  }

  handleResize(aspect: number): void {
    this.perspCamera.aspect = aspect;
    this.perspCamera.updateProjectionMatrix();

    const frustum = this.spherical.radius * 0.5;
    this.orthoCamera.left = -frustum * aspect;
    this.orthoCamera.right = frustum * aspect;
    this.orthoCamera.top = frustum;
    this.orthoCamera.bottom = -frustum;
    this.orthoCamera.updateProjectionMatrix();
  }

  // --- Private: Input Handling ---

  private bindEvents(): void {
    this.canvas.addEventListener('pointerdown', this.onPointerDown);
    this.canvas.addEventListener('pointermove', this.onPointerMove);
    this.canvas.addEventListener('pointerup', this.onPointerUp);
    this.canvas.addEventListener('wheel', this.onWheel, { passive: false });
    this.canvas.addEventListener('touchstart', this.onTouchStart, { passive: false });
    this.canvas.addEventListener('touchmove', this.onTouchMove, { passive: false });
    this.canvas.addEventListener('touchend', this.onTouchEnd);

    // Prevent context menu on right click
    this.canvas.addEventListener('contextmenu', (e) => e.preventDefault());
  }

  private onPointerDown = (e: PointerEvent): void => {
    if (!this.enabled) return;
    if (e.button === 1) { // Middle click (wheel) — orbit
      this.isDragging = true;
    } else if (e.button === 2) { // Right click — pan
      this.isRightDragging = true;
    }
    this.lastMouse = { x: e.clientX, y: e.clientY };
  };

  private onPointerMove = (e: PointerEvent): void => {
    const dx = e.clientX - this.lastMouse.x;
    const dy = e.clientY - this.lastMouse.y;
    this.lastMouse = { x: e.clientX, y: e.clientY };

    if (this.isDragging && !this.lockOrbit) {
      // Orbit
      this.sphericalTarget.theta -= dx * this.orbitSpeed;
      this.sphericalTarget.phi -= dy * this.orbitSpeed;
      this.sphericalTarget.phi = MathUtils.clamp(
        this.sphericalTarget.phi, this.minPolar, this.maxPolar
      );
      this.onDirty?.();
    }

    if (this.isRightDragging && !this.lockPan) {
      // Pan
      this.pan(dx, dy);
      this.onDirty?.();
    }
  };

  private onPointerUp = (): void => {
    this.isDragging = false;
    this.isRightDragging = false;
  };

  private onWheel = (e: WheelEvent): void => {
    if (!this.enabled) return;
    e.preventDefault();
    const delta = e.deltaY > 0 ? 1 : -1;
    const oldRadius = this.sphericalTarget.radius;
    this.sphericalTarget.radius *= 1 + delta * this.zoomSpeed;
    this.sphericalTarget.radius = MathUtils.clamp(
      this.sphericalTarget.radius, this.minDist, this.maxDist
    );

    // Bidirectional zolly: if zolly mode is active, adjust FOV to keep subject apparent size constant.
    if (this._zolly && this.onFovChanged) {
      const newRadius = this.sphericalTarget.radius;
      // height = 2 * r * tan(fov/2)  → maintain height, solve for new fov
      const currentFov = this.perspCamera.fov;
      const h = 2 * oldRadius * Math.tan(MathUtils.degToRad(currentFov) / 2);
      const newFovRad = 2 * Math.atan(h / (2 * newRadius));
      const newFov = MathUtils.clamp(MathUtils.radToDeg(newFovRad), 1, 179);
      // Push the new FOV into the store (will be applied on next frame via setFOV)
      this.onFovChanged(newFov);
    }

    this.onDirty?.();
  };

  // --- Touch Support ---

  private onTouchStart = (e: TouchEvent): void => {
    if (!this.enabled) return;
    e.preventDefault();
    if (e.touches.length === 1) {
      this.isDragging = true;
      this.lastMouse = { x: e.touches[0].clientX, y: e.touches[0].clientY };
    } else if (e.touches.length === 2) {
      this.isDragging = false;
      this.isPinching = true;
      this.lastPinchDist = this.getTouchDistance(e.touches);
    }
  };

  private onTouchMove = (e: TouchEvent): void => {
    e.preventDefault();
    if (e.touches.length === 1 && this.isDragging && !this.lockOrbit) {
      const dx = e.touches[0].clientX - this.lastMouse.x;
      const dy = e.touches[0].clientY - this.lastMouse.y;
      this.lastMouse = { x: e.touches[0].clientX, y: e.touches[0].clientY };

      this.sphericalTarget.theta -= dx * this.orbitSpeed;
      this.sphericalTarget.phi -= dy * this.orbitSpeed;
      this.sphericalTarget.phi = MathUtils.clamp(
        this.sphericalTarget.phi, this.minPolar, this.maxPolar
      );
      this.onDirty?.();
    } else if (e.touches.length === 2 && this.isPinching) {
      const dist = this.getTouchDistance(e.touches);
      const delta = this.lastPinchDist - dist;
      this.sphericalTarget.radius *= 1 + delta * 0.005;
      this.sphericalTarget.radius = MathUtils.clamp(
        this.sphericalTarget.radius, this.minDist, this.maxDist
      );
      this.lastPinchDist = dist;
      this.onDirty?.();
    }
  };

  private onTouchEnd = (): void => {
    this.isDragging = false;
    this.isPinching = false;
  };

  private getTouchDistance(touches: TouchList): number {
    const dx = touches[0].clientX - touches[1].clientX;
    const dy = touches[0].clientY - touches[1].clientY;
    return Math.sqrt(dx * dx + dy * dy);
  }

  private pan(dx: number, dy: number): void {
    const camera = this.camera;
    // updateMatrixWorld() is NOT needed here — update() runs every frame and keeps matrices current.

    const right = new Vector3();
    const up = new Vector3();

    right.setFromMatrixColumn(camera.matrixWorld, 0); // Camera right
    up.setFromMatrixColumn(camera.matrixWorld, 1);    // Camera up

    const scale = this.spherical.radius * this.panSpeed;
    this.panOffset.add(right.multiplyScalar(-dx * scale));
    this.panOffset.add(up.multiplyScalar(dy * scale));
  }

  private syncCameras(): void {
    // Sync position and orientation between cameras
    const active = this.camera;
    active.position.copy(
      this.mode === 'perspective'
        ? this.orthoCamera.position
        : this.perspCamera.position
    );
    active.lookAt(this.target);
    if (this.roll !== 0) {
      active.rotateZ(this.roll * MathUtils.DEG2RAD);
    }
  }

  dispose(): void {
    this.canvas.removeEventListener('pointerdown', this.onPointerDown);
    this.canvas.removeEventListener('pointermove', this.onPointerMove);
    this.canvas.removeEventListener('pointerup', this.onPointerUp);
    this.canvas.removeEventListener('wheel', this.onWheel);
    this.canvas.removeEventListener('touchstart', this.onTouchStart);
    this.canvas.removeEventListener('touchmove', this.onTouchMove);
    this.canvas.removeEventListener('touchend', this.onTouchEnd);
  }
}
