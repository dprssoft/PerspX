import { Vector2, type Camera, Object3D } from 'three';
import { SelectionBox } from 'three/addons/interactive/SelectionBox.js';
import type { SceneManager } from './scene';
import type { TransformSystem } from '../transforms/transform-controls';
import { isCompactMode } from '../stores/appMode.svelte';

/** Press-and-drag posing of puppet body parts (implemented by PoseSystem). */
export interface PartDragHandler {
  beginPartDrag(ndc: Vector2, camera: Camera): boolean;
  movePartDrag(ndc: Vector2, camera: Camera): void;
  endPartDrag(): void;
  hoverPart(ndc: Vector2 | null, camera: Camera): boolean;
}
import { uiStore } from '../stores/ui';
import { get } from 'svelte/store';
import { cameraStore } from '../stores/camera';

export class InputSystem {
  private mouse = new Vector2();
  private canvas: HTMLCanvasElement;
  private camera: Camera;
  private sceneManager: SceneManager;
  private selectionBox: SelectionBox;
  
  // Track pointer-down to detect a real click (not a drag)
  private pointerDownPos = { x: 0, y: 0 };
  private isDragging = false;
  private isMarquee = false;
  private isPointerDown = false;
  private transformSystem?: TransformSystem;
  private cameraController?: any;
  /**
   * Called when a puppet body part is clicked. Returns true if it handled the
   * click as a joint selection (so the normal object selection is skipped).
   */
  public partClickHandler: ((id: string, jointName: string, additive: boolean) => boolean) | null = null;
  public partDragHandler: PartDragHandler | null = null;
  private isPartDrag = false;
  private hoverFrame: number | null = null;
  private hoverEvent: PointerEvent | null = null;

  // Track tap-and-hold for touch selection
  private holdTimer: number | null = null;
  private isTouchSelectionMode = false;

  constructor(canvas: HTMLCanvasElement, camera: Camera, sceneManager: SceneManager) {
    this.canvas = canvas;
    this.camera = camera;
    this.sceneManager = sceneManager;
    this.selectionBox = new SelectionBox(this.camera, this.sceneManager.scene);

    this.canvas.addEventListener('pointerdown', this.onPointerDown);
    this.canvas.addEventListener('pointermove', this.onPointerMove);
    this.canvas.addEventListener('pointerleave', this.onPointerLeave);
    this.canvas.addEventListener('pointercancel', this.onPointerCancel);
    window.addEventListener('pointerup', this.onPointerUp);
  }

  setTransformSystem(ts: TransformSystem) {
    this.transformSystem = ts;
  }

  setCameraController(cc: any) {
    this.cameraController = cc;
  }

  private onPointerDown = (e: PointerEvent): void => {
    if (e.button !== 0) return;

    // Ignore if clicking on a transform gizmo handle
    if (this.transformSystem && this.transformSystem.controls.axis !== null) return;

    // Press on a puppet body part: select it and pose it by dragging
    // (Shift-click still selects the whole figure the normal way)
    if (this.partDragHandler && !e.shiftKey && !isCompactMode()) {
      if (this.partDragHandler.beginPartDrag(this.eventToNdc(e), this.camera)) {
        this.isPartDrag = true;
        if (this.cameraController) this.cameraController.enabled = false;
        try { this.canvas.setPointerCapture(e.pointerId); } catch { /* not critical */ }
        this.canvas.style.cursor = 'grabbing';
        return;
      }
    }

    this.isPointerDown = true;
    this.pointerDownPos = { x: e.clientX, y: e.clientY };
    this.isDragging = false;
    this.isTouchSelectionMode = false;

    // Touch selection tap-and-hold removed
  };

  private onPointerMove = (e: PointerEvent): void => {
    if (this.isPartDrag) {
      this.partDragHandler?.movePartDrag(this.eventToNdc(e), this.camera);
      return;
    }
    if (!this.isPointerDown) {
      if (e.pointerType === 'mouse' && e.buttons === 0) this.scheduleHover(e);
      return;
    }

    // Ignore if transform gizmo is being interacted with
    if (this.transformSystem && this.transformSystem.controls.dragging) return;

    const dx = e.clientX - this.pointerDownPos.x;
    const dy = e.clientY - this.pointerDownPos.y;
    if (Math.sqrt(dx * dx + dy * dy) > 4) {
      this.isDragging = true;
      
      // Marquee selection box
      if (e.buttons === 1) { // Left mouse button is held down
        if (e.pointerType === 'touch') {
          // Can still trigger marquee if needed, but usually mobile users rely on taps
        } else {
          this.isMarquee = true;
          uiStore.update(s => ({
            ...s,
            marquee: {
              active: true,
              startX: this.pointerDownPos.x,
              startY: this.pointerDownPos.y,
              currentX: e.clientX,
              currentY: e.clientY
            }
          }));
        }
      }
    }
  };

  private onPointerUp = (e: PointerEvent): void => {
    if (e.button !== 0) return;

    if (this.isPartDrag) {
      this.isPartDrag = false;
      this.partDragHandler?.endPartDrag();
      if (this.cameraController) this.cameraController.enabled = true;
      try { this.canvas.releasePointerCapture(e.pointerId); } catch { /* not critical */ }
      this.canvas.style.cursor = '';
      this.scheduleHover(e);
      return;
    }

    if (this.cameraController) {
      this.cameraController.lockOrbit = false;
    }

    if (!this.isPointerDown) return;
    this.isPointerDown = false;

    // Ignore if releasing a transform gizmo handle
    if (this.transformSystem && this.transformSystem.controls.axis !== null) return;

    if (this.isMarquee) {
      this.isMarquee = false;
      uiStore.update(s => ({ ...s, marquee: { ...s.marquee, active: false } }));
      this.performBoxSelection(e, e.shiftKey || get(uiStore).transformMode === 'select');
    } else if (!this.isDragging) {
      // Single tap / click selection
      this.performSelection(e, e.shiftKey || get(uiStore).transformMode === 'select');
    }
  };

  private applyFisheye(x: number, y: number): { x: number, y: number } {
    const state = get(cameraStore);
    if (!state.fisheye || state.fisheyeIntensity === 0) return { x, y };

    const r2 = x * x + y * y;
    const k = state.fisheyeIntensity * 0.009;
    const maxScale = 1.0 + k * 2.0;
    const scale = (1.0 + k * r2) / maxScale;
    return { x: x * scale, y: y * scale };
  }

  private applySwirl(x: number, y: number): { x: number, y: number } {
    const state = get(cameraStore);
    if (!state.swirl || state.swirlAmount === 0) return { x, y };
    
    const uvX = (x + 1) / 2;
    const uvY = (y + 1) / 2;
    
    const pX = uvX - 0.5;
    const pY = uvY - 0.5;
    
    const r = Math.sqrt(pX * pX + pY * pY);
    const decay = r / state.swirlRadius;
    const rot = state.swirlAmount * Math.exp(-(decay * decay));
    
    const cosT = Math.cos(rot);
    const sinT = Math.sin(rot);
    
    const nx = pX * cosT - pY * sinT;
    const ny = pX * sinT + pY * cosT;
    
    const ndcX = (nx + 0.5) * 2 - 1;
    const ndcY = (ny + 0.5) * 2 - 1;
    
    return { x: ndcX, y: ndcY };
  }

  /** Pointer position in normalized device coordinates, with the camera lens effects applied. */
  private eventToNdc(e: PointerEvent): Vector2 {
    const rect = this.canvas.getBoundingClientRect();
    const x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
    const y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
    let warped = this.applySwirl(x, y);
    warped = this.applyFisheye(warped.x, warped.y);
    return new Vector2(warped.x, warped.y);
  }

  /** Hover feedback over puppet parts, at most once per frame. */
  private scheduleHover(e: PointerEvent) {
    if (!this.partDragHandler || isCompactMode()) return;
    this.hoverEvent = e;
    if (this.hoverFrame !== null) return;
    this.hoverFrame = requestAnimationFrame(() => {
      this.hoverFrame = null;
      const ev = this.hoverEvent;
      if (!ev || !this.partDragHandler) return;
      const gizmoHovered = this.transformSystem && this.transformSystem.controls.axis !== null;
      const over = !gizmoHovered && this.partDragHandler.hoverPart(this.eventToNdc(ev), this.camera);
      if (!gizmoHovered) this.canvas.style.cursor = over ? 'grab' : '';
    });
  }

  private onPointerCancel = (): void => {
    if (!this.isPartDrag) return;
    this.isPartDrag = false;
    this.partDragHandler?.endPartDrag();
    if (this.cameraController) this.cameraController.enabled = true;
    this.canvas.style.cursor = '';
  };

  private onPointerLeave = (): void => {
    if (this.isPartDrag || !this.partDragHandler) return;
    this.partDragHandler.hoverPart(null, this.camera);
    this.canvas.style.cursor = '';
  };

  private performSelection(e: PointerEvent, additive: boolean) {
    const rect = this.canvas.getBoundingClientRect();
    let x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
    let y = -((e.clientY - rect.top) / rect.height) * 2 + 1;

    let warped = this.applySwirl(x, y);
    warped = this.applyFisheye(warped.x, warped.y);
    this.mouse.x = warped.x;
    this.mouse.y = warped.y;

    const hit = this.sceneManager.raycastFromScreen(this.mouse, this.camera);
    if (hit) {
      if (hit.jointName && this.partClickHandler?.(hit.id, hit.jointName, e.shiftKey)) return;
      this.sceneManager.select(hit.id, additive);
    } else if (!additive) {
      this.sceneManager.deselectAll();
    }
  }

  private performBoxSelection(e: PointerEvent, additive: boolean) {
    const rect = this.canvas.getBoundingClientRect();
    let startX = ((this.pointerDownPos.x - rect.left) / rect.width) * 2 - 1;
    let startY = -((this.pointerDownPos.y - rect.top) / rect.height) * 2 + 1;
    let endX = ((e.clientX - rect.left) / rect.width) * 2 - 1;
    let endY = -((e.clientY - rect.top) / rect.height) * 2 + 1;

    let warpedStart = this.applySwirl(startX, startY);
    warpedStart = this.applyFisheye(warpedStart.x, warpedStart.y);
    
    let warpedEnd = this.applySwirl(endX, endY);
    warpedEnd = this.applyFisheye(warpedEnd.x, warpedEnd.y);

    // SelectionBox expects top-left and bottom-right points
    this.selectionBox.startPoint.set(Math.min(warpedStart.x, warpedEnd.x), Math.max(warpedStart.y, warpedEnd.y), 0.5);
    this.selectionBox.endPoint.set(Math.max(warpedStart.x, warpedEnd.x), Math.min(warpedStart.y, warpedEnd.y), 0.5);

    const intersects = this.selectionBox.select();
    const hitIds = new Set<string>();
    
    const checkObj = (obj: Object3D) => {
      let hit: Object3D | null = obj;
      while (hit && !hit.userData.PerspXId) {
        hit = hit.parent;
      }
      if (hit?.userData.PerspXId) {
        if (hit.name !== '_PerspX_grid' && hit.name !== '_PerspX_ground') {
          hitIds.add(hit.userData.PerspXId);
        }
      }
    };
    
    for (const obj of intersects) {
      checkObj(obj as Object3D);
    }

    // Filter out hidden objects
    for (const id of [...hitIds]) {
      const meta = this.sceneManager.getMeta(id);
      if (meta && meta.visible === false) hitIds.delete(id);
    }

    if (hitIds.size > 0) {
      this.sceneManager.selectMultiple(Array.from(hitIds), additive);
    } else if (!additive) {
      this.sceneManager.deselectAll();
    }
  }
  
  updateCamera(camera: Camera) {
    this.camera = camera;
    this.selectionBox.camera = camera;
  }

  dispose() {
    this.canvas.removeEventListener('pointerdown', this.onPointerDown);
    this.canvas.removeEventListener('pointermove', this.onPointerMove);
    this.canvas.removeEventListener('pointerleave', this.onPointerLeave);
    this.canvas.removeEventListener('pointercancel', this.onPointerCancel);
    window.removeEventListener('pointerup', this.onPointerUp);
    if (this.hoverFrame !== null) cancelAnimationFrame(this.hoverFrame);
  }
}
