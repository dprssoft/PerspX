import { Scene, Object3D, Raycaster, Vector2, Vector3, Camera, BoxHelper } from "three";
import { generateId } from "$lib/utils/math";

export type ObjectType = "primitive" | "model" | "light" | "helper" | "group" | "puppet";

export interface SceneObjectMeta {
  id: string;
  name: string;
  type: ObjectType;
  locked: boolean;
  visible: boolean;
  createdAt: number;
  groupId?: string;
}

export interface SceneGroup {
  id: string;
  name: string;
  collapsed: boolean;
  visible: boolean;
  createdAt: number;
}

export type SceneEventType =
  | "object-added"
  | "object-removed"
  | "selection-changed"
  | "object-updated"
  | "group-changed";

export type SceneEventCallback = (data: any) => void;

export class SceneManager {
  public readonly scene: Scene;
  private objects: Map<string, Object3D> = new Map();
  private metadata: Map<string, SceneObjectMeta> = new Map();
  private objectIds: string[] = [];
  private rootOrder: string[] = [];
  private groups: Map<string, SceneGroup> = new Map();
  private selectedIds: Set<string> = new Set();
  /** Cached flat list of objects eligible for raycasting. Rebuilt on add/remove. */
  private _raycastTargets: Object3D[] = [];
  private selectionBoxes: Map<string, BoxHelper> = new Map();
  private listeners: Map<SceneEventType, SceneEventCallback[]> = new Map();
  private raycaster = new Raycaster();

  constructor(scene: Scene) {
    this.scene = scene;
    if (this.raycaster.params.Line) {
      this.raycaster.params.Line.threshold = 0.05; // Make line selection much more precise
    }
  }

  public updateSelectionBoxes() {
    // Disabled: removed blue selection boxes.
  }

  /** Call every frame to keep box outlines in sync without adding/removing boxes. */
  public tickSelectionBoxes() {
    // Disabled: removed blue selection boxes.
  }

  // --- Object Lifecycle ---

  addObject(object: Object3D, type: ObjectType, baseName?: string, explicitId?: string, explicitMeta?: SceneObjectMeta): string {
    const id = explicitId || generateId();
    const name = baseName ? this.generateUniqueName(baseName) : "Object";

    object.userData.PerspXId = id;

    const meta: SceneObjectMeta = explicitMeta || {
      id,
      name,
      type,
      locked: false,
      visible: true,
      createdAt: Date.now(),
    };

    this.objects.set(id, object);
    this.metadata.set(id, meta);
    this.scene.add(object);
    this.objectIds.push(id);
    if (!meta.groupId) {
      this.rootOrder.push(id);
    }
    this.rebuildRaycastTargets();

    this.emit("object-added", { id, object, meta });
    return id;
  }

  removeObject(id: string): void {
    const object = this.objects.get(id);
    if (!object) return;

    this.scene.remove(object);
    this.objects.delete(id);
    this.metadata.delete(id);
    
    const index = this.objectIds.indexOf(id);
    if (index !== -1) this.objectIds.splice(index, 1);

    const rootIdx = this.rootOrder.indexOf(id);
    if (rootIdx !== -1) this.rootOrder.splice(rootIdx, 1);

    this.rebuildRaycastTargets();

    const wasSelected = this.selectedIds.has(id);
    if (wasSelected) {
      this.selectedIds.delete(id);
      this.updateSelectionBoxes();
    }
    // Deep dispose: traverse all descendants and clean up geometry + materials.
    // This is essential for 3D models (Groups with many child Meshes/LineSegments).
    object.traverse((child: any) => {
      if (child.geometry) child.geometry.dispose();
      if (child.material) {
        const mat = child.material;
        if (Array.isArray(mat)) mat.forEach((m: any) => m.dispose());
        else mat.dispose();
      }
    });

    this.emit("object-removed", { id });
    if (wasSelected) {
      this.emit("selection-changed", { selectedIds: [...this.selectedIds] });
    }
  }

  clearAll(): void {
    const ids = [...this.objects.keys()];
    for (const id of ids) this.removeObject(id);
  }

  private rebuildRaycastTargets(): void {
    this._raycastTargets = [];
    this.scene.traverse((child) => {
      if (child.name === '_PerspX_grid' || child.name === '_PerspX_ground') return;
      if (child.userData.PerspXId) {
        const meta = this.metadata.get(child.userData.PerspXId);
        if (meta && this.isEffectivelyVisible(meta)) {
          this._raycastTargets.push(child);
        }
      }
    });
  }

  private isEffectivelyVisible(meta: SceneObjectMeta): boolean {
    if (meta.visible === false) return false;
    if (meta.groupId) {
      const group = this.groups.get(meta.groupId);
      if (group && group.visible === false) return false;
    }
    return true;
  }

  setVisibility(id: string, visible: boolean): void {
    const obj = this.objects.get(id);
    const meta = this.metadata.get(id);
    if (!obj || !meta) return;
    obj.visible = visible;
    meta.visible = visible;
    this.rebuildRaycastTargets();   // keep raycasts in sync
    this.emit('object-updated', { id, meta });
  }

  // --- Query ---

  getObject(id: string): Object3D | undefined {
    return this.objects.get(id);
  }

  getMeta(id: string): SceneObjectMeta | undefined {
    return this.metadata.get(id);
  }

  getAllObjects(): Array<{
    id: string;
    object: Object3D;
    meta: SceneObjectMeta;
  }> {
    const result: Array<{
      id: string;
      object: Object3D;
      meta: SceneObjectMeta;
    }> = [];
    for (const id of this.objectIds) {
      const object = this.objects.get(id);
      const meta = this.metadata.get(id);
      if (object && meta) {
        result.push({ id, object, meta });
      }
    }
    return result;
  }

  // --- Reordering ---

  moveObjectBefore(objectId: string, targetId: string): void {
    if (objectId === targetId) return;
    const targetMeta = this.metadata.get(targetId);
    if (!targetMeta) return;

    const currentIndex = this.objectIds.indexOf(objectId);
    if (currentIndex !== -1) this.objectIds.splice(currentIndex, 1);

    const targetIndex = this.objectIds.indexOf(targetId);
    if (targetIndex !== -1) {
      this.objectIds.splice(targetIndex, 0, objectId);
    } else {
      this.objectIds.push(objectId);
    }

    this.moveToGroup(objectId, targetMeta.groupId);
    this.emit('object-updated', { id: objectId, meta: this.metadata.get(objectId)! });
  }

  moveObjectAfter(objectId: string, targetId: string): void {
    if (objectId === targetId) return;
    const targetMeta = this.metadata.get(targetId);
    if (!targetMeta) return;

    const currentIndex = this.objectIds.indexOf(objectId);
    if (currentIndex !== -1) this.objectIds.splice(currentIndex, 1);

    const targetIndex = this.objectIds.indexOf(targetId);
    if (targetIndex !== -1) {
      this.objectIds.splice(targetIndex + 1, 0, objectId);
    } else {
      this.objectIds.push(objectId);
    }

    this.moveToGroup(objectId, targetMeta.groupId);
    this.emit('object-updated', { id: objectId, meta: this.metadata.get(objectId)! });
  }

  getObjectsByType(
    type: ObjectType,
  ): Array<{ id: string; object: Object3D; meta: SceneObjectMeta }> {
    return this.getAllObjects().filter((entry) => entry.meta.type === type);
  }

  // --- Groups ---

  createGroup(name: string, insertAtId?: string): string {
    const id = generateId();
    this.groups.set(id, {
      id,
      name,
      collapsed: false,
      visible: true,
      createdAt: Date.now()
    });
    
    if (insertAtId) {
      let idx = this.rootOrder.indexOf(insertAtId);
      if (idx === -1) {
        const meta = this.metadata.get(insertAtId);
        if (meta && meta.groupId) idx = this.rootOrder.indexOf(meta.groupId);
      }
      if (idx !== -1) this.rootOrder.splice(idx, 0, id);
      else this.rootOrder.push(id);
    } else {
      this.rootOrder.push(id);
    }
    
    this.emit("group-changed", { type: "create", id });
    return id;
  }

  restoreGroup(group: SceneGroup): void {
    this.groups.set(group.id, { ...group });
    if (!this.rootOrder.includes(group.id)) {
      this.rootOrder.push(group.id);
    }
    this.emit("group-changed", { type: "create", id: group.id });
  }

  deleteGroup(id: string): void {
    if (!this.groups.has(id)) return;
    
    // Delete all members
    const members = this.getMembersOfGroup(id);
    for (const memberId of members) {
      this.removeObject(memberId);
    }
    
    this.groups.delete(id);
    const rootIdx = this.rootOrder.indexOf(id);
    if (rootIdx !== -1) this.rootOrder.splice(rootIdx, 1);
    
    this.rebuildRaycastTargets();
    this.emit("group-changed", { type: "delete", id });
  }

  renameGroup(id: string, name: string): void {
    const group = this.groups.get(id);
    if (!group) return;
    const trimmed = name.trim();
    if (!trimmed || trimmed === group.name) return;
    this.groups.set(id, { ...group, name: trimmed });
    this.emit("group-changed", { type: "rename", id });
  }

  setGroupCollapsed(id: string, collapsed: boolean): void {
    const group = this.groups.get(id);
    if (!group) return;
    this.groups.set(id, { ...group, collapsed });
    this.emit("group-changed", { type: "collapse", id });
  }

  setGroupVisible(id: string, visible: boolean): void {
    const group = this.groups.get(id);
    if (!group) return;
    this.groups.set(id, { ...group, visible });
    
    // Deselect members if becoming hidden
    if (!visible) {
      let changed = false;
      for (const [objId, meta] of this.metadata) {
        if (meta.groupId === id && this.selectedIds.has(objId)) {
          this.selectedIds.delete(objId);
          changed = true;
        }
      }
      if (changed) {
        this.updateSelectionBoxes();
        this.emit("selection-changed", { selectedIds: [...this.selectedIds] });
      }
    }
    
    this.rebuildRaycastTargets();
    this.emit("group-changed", { type: "visible", id });
  }

  moveToGroup(objectId: string, groupId: string | undefined): void {
    const meta = this.metadata.get(objectId);
    if (!meta) return;
    if (groupId !== undefined && !this.groups.has(groupId)) return;
    if (meta.groupId === groupId) return;
    
    const oldGroupId = meta.groupId;
    meta.groupId = groupId;
    
    if (oldGroupId === undefined && groupId !== undefined) {
      const idx = this.rootOrder.indexOf(objectId);
      if (idx !== -1) this.rootOrder.splice(idx, 1);
    } else if (oldGroupId !== undefined && groupId === undefined) {
      this.rootOrder.push(objectId);
    }
    
    this.rebuildRaycastTargets();
    this.emit("group-changed", { type: "move", objectId, groupId });
  }

  getRootOrder(): string[] {
    return [...this.rootOrder];
  }

  setRootOrder(order: string[]): void {
    this.rootOrder = [...order];
  }

  private prepareRootMove(itemId: string) {
    if (this.groups.has(itemId)) {
      const idx = this.rootOrder.indexOf(itemId);
      if (idx !== -1) this.rootOrder.splice(idx, 1);
    } else {
      const meta = this.metadata.get(itemId);
      if (meta && meta.groupId) {
        this.moveToGroup(itemId, undefined);
        this.rootOrder.pop();
      } else {
        const idx = this.rootOrder.indexOf(itemId);
        if (idx !== -1) this.rootOrder.splice(idx, 1);
      }
    }
  }

  moveRootItemBefore(itemId: string, targetId: string): void {
    if (itemId === targetId) return;
    this.prepareRootMove(itemId);
    
    const targetIndex = this.rootOrder.indexOf(targetId);
    if (targetIndex !== -1) this.rootOrder.splice(targetIndex, 0, itemId);
    else this.rootOrder.push(itemId);
    
    this.emit('group-changed', { type: "reorder" });
  }

  moveRootItemAfter(itemId: string, targetId: string): void {
    if (itemId === targetId) return;
    this.prepareRootMove(itemId);
    
    const targetIndex = this.rootOrder.indexOf(targetId);
    if (targetIndex !== -1) this.rootOrder.splice(targetIndex + 1, 0, itemId);
    else this.rootOrder.push(itemId);
    
    this.emit('group-changed', { type: "reorder" });
  }

  getGroups(): SceneGroup[] {
    return Array.from(this.groups.values()).sort((a, b) => a.createdAt - b.createdAt);
  }

  getGroup(id: string): SceneGroup | undefined {
    return this.groups.get(id);
  }

  getMembersOfGroup(groupId: string): string[] {
    const members = [];
    for (const [id, meta] of this.metadata) {
      if (meta.groupId === groupId) members.push(id);
    }
    return members;
  }

  // --- Selection ---

  select(id: string, additive = false): void {
    const meta = this.metadata.get(id);
    if (meta && !this.isEffectivelyVisible(meta)) return;
    if (!additive) {
      this.selectedIds.clear();
      this.selectedIds.add(id);
    } else {
      if (this.selectedIds.has(id)) {
        this.selectedIds.delete(id);
      } else {
        this.selectedIds.add(id);
      }
    }
    this.updateSelectionBoxes();
    this.emit("selection-changed", { selectedIds: [...this.selectedIds] });
  }

  selectMultiple(ids: string[], additive = false): void {
    ids = ids.filter(id => {
      const meta = this.metadata.get(id);
      return meta && this.isEffectivelyVisible(meta);
    });
    if (!additive) {
      this.selectedIds.clear();
      for (const id of ids) {
        this.selectedIds.add(id);
      }
    } else {
      for (const id of ids) {
        if (this.selectedIds.has(id)) {
          this.selectedIds.delete(id);
        } else {
          this.selectedIds.add(id);
        }
      }
    }
    this.updateSelectionBoxes();
    this.emit("selection-changed", { selectedIds: [...this.selectedIds] });
  }

  deselect(id: string): void {
    this.selectedIds.delete(id);
    this.updateSelectionBoxes();
    this.emit("selection-changed", { selectedIds: [...this.selectedIds] });
  }

  deselectAll(): void {
    this.selectedIds.clear();
    this.updateSelectionBoxes();
    this.emit("selection-changed", { selectedIds: [] });
  }

  getSelectedIds(): string[] {
    return [...this.selectedIds];
  }

  getSelectedObjects(): Object3D[] {
    return this.getSelectedIds()
      .map((id) => this.objects.get(id))
      .filter(Boolean) as Object3D[];
  }

  isSelected(id: string): boolean {
    return this.selectedIds.has(id);
  }

  // --- Raycasting (Click-to-Select) ---

  raycastFromScreen(
    screenPos: Vector2,
    camera: Camera,
  ): { id: string; object: Object3D; jointName?: string; point: Vector3 } | null {
    this.raycaster.setFromCamera(screenPos, camera);

    const intersects = this.raycaster.intersectObjects(this._raycastTargets, true);
    if (intersects.length === 0) return null;

    // Walk up to find the registered parent
    let hit = intersects[0].object;
    while (hit && !hit.userData.PerspXId) {
      hit = hit.parent as Object3D;
    }

    if (!hit?.userData.PerspXId) return null;

    const id: string = hit.userData.PerspXId;
    const object = this.objects.get(id)!;

    // Puppets: also report which body part (joint) was clicked. Prefer the first
    // solid mesh of this puppet, so hidden overlay lines don't steal the pick.
    let jointName: string | undefined;
    let point = intersects[0].point;
    if (object?.userData.isPuppet) {
      const ordered = [
        ...intersects.filter((i) => i.object.userData.isBaseMesh),
        ...intersects,
      ];
      for (const i of ordered) {
        let o: Object3D | null = i.object;
        let joint: string | undefined;
        while (o && !o.userData.PerspXId) {
          if (!joint && o.userData.jointName) joint = o.userData.jointName;
          o = o.parent;
        }
        if (o?.userData.PerspXId === id && joint) {
          jointName = joint;
          point = i.point;
          break;
        }
      }
    }

    // Return the actual object from the registry (so selecting a helper returns the light)
    return { id, object, jointName, point };
  }

  // --- Naming ---

  private generateUniqueName(baseName: string): string {
    // We walk the entire metadata map every time. This is O(n),
    // but for typical scene sizes (<1000 objects) this is fine.
    // It gracefully handles renumbering if earlier copies are deleted.
    let suffix = 1;
    let name = `${baseName} ${suffix}`;
    const existingNames = new Set(Array.from(this.metadata.values()).map(m => m.name));
    
    while (existingNames.has(name)) {
      suffix++;
      name = `${baseName} ${suffix}`;
    }
    return name;
  }

  renameObject(id: string, newName: string): void {
    const meta = this.metadata.get(id);
    if (!meta) return;
    const trimmed = newName.trim();
    if (!trimmed || trimmed === meta.name) return;
    meta.name = trimmed;
    this.emit('object-updated', { id, meta });
  }

  duplicateObject(id: string): string | null {
    const original = this.objects.get(id);
    const meta = this.metadata.get(id);
    if (!original || !meta) return null;

    const clone = original.clone();
    if (original.userData.isPuppet) {
      // Puppet parts get their own geometry/materials, so deleting one copy
      // can't dispose buffers the other still uses, and joint highlights stay separate.
      clone.traverse((child: any) => {
        if (child.geometry) child.geometry = child.geometry.clone();
        if (child.material) {
          child.material = Array.isArray(child.material)
            ? child.material.map((m: any) => m.clone())
            : child.material.clone();
          if (child.material.emissive) child.material.emissive.setHex(0x000000);
        }
      });
    }
    // Offset slightly so the duplicate is distinguishable in the viewport
    clone.position.x += 0.5;
    clone.position.z += 0.5;

    // Strip the old PerspXId so addObject generates a fresh one
    clone.traverse((child) => { delete child.userData.PerspXId; });

    // Generate a unique copy name: strip trailing " (Copy N)" first, then suffix
    const baseName = meta.name.replace(/ \(Copy(?: \d+)?\)$/, '');
    const copyBase = `${baseName} (Copy)`;
    const existingNames = new Set(Array.from(this.metadata.values()).map(m => m.name));
    let copyName = copyBase;
    let n = 1;
    while (existingNames.has(copyName)) {
      n++;
      copyName = `${baseName} (Copy ${n})`;
    }

    // Let addObject create a clean id + default meta, then patch the name
    const newId = this.addObject(clone, meta.type, baseName);
    const newMeta = this.metadata.get(newId);
    if (newMeta) {
      newMeta.name = copyName;
      newMeta.visible = meta.visible;
      // emit update so the store reflects the correct name
      this.emit('object-updated', { id: newId, meta: newMeta });
    }
    return newId;
  }

  // --- Events ---

  on(event: SceneEventType, callback: SceneEventCallback): void {
    if (!this.listeners.has(event)) this.listeners.set(event, []);
    this.listeners.get(event)!.push(callback);
  }

  off(event: SceneEventType, callback: SceneEventCallback): void {
    const cbs = this.listeners.get(event);
    if (!cbs) return;
    const idx = cbs.indexOf(callback);
    if (idx !== -1) cbs.splice(idx, 1);
  }

  private emit(event: SceneEventType, data: any): void {
    const cbs = this.listeners.get(event);
    if (cbs) cbs.forEach((cb) => cb(data));
  }
}
