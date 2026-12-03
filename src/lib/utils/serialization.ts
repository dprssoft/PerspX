import type { SceneManager, SceneObjectMeta, SceneGroup } from '$lib/core/scene';
import type { ObjectManager } from '$lib/objects/object-manager';
import type { LightManager } from '$lib/lighting/light-manager';
import type { CameraState } from '$lib/stores/camera';
import { Vector3 } from 'three';
import { get } from 'svelte/store';
import { uiStore } from '$lib/stores/ui';
import { shaderStore, setShader, setShaderParam, type ShaderType, type ShaderParams } from '$lib/stores/shader.svelte';
import { getPose, applyPose, type PuppetPose } from '$lib/objects/puppet/pose';

export interface SnapshotObject {
  meta: SceneObjectMeta;
  position: [number, number, number];
  rotation: [number, number, number];
  scale: [number, number, number];
  itemType?: string;
  intensity?: number;
  color?: string;
  /** For models: the original filename at time of import (not re-loadable from JSON). */
  originalFileName?: string;
  /** For puppets: joint rotations, hip position and limits setting. */
  pose?: PuppetPose;
}

export interface SceneSnapshot {
  objects: SnapshotObject[];
  selectedIds: string[];
  groups?: SceneGroup[];
  camera?: CameraState;
  cameraPosition?: [number, number, number];
  cameraTarget?: [number, number, number];
  overlays?: any;
  shader?: { active: ShaderType, params: Record<string, number> };
}

export function serializeScene(sceneManager: SceneManager, cameraState?: CameraState, cameraController?: any): SceneSnapshot {
  const objects = sceneManager.getAllObjects().map(({ object, meta }) => ({
    meta,
    position: [object.position.x, object.position.y, object.position.z] as [number, number, number],
    rotation: [object.rotation.x, object.rotation.y, object.rotation.z] as [number, number, number],
    scale: [object.scale.x, object.scale.y, object.scale.z] as [number, number, number],
    itemType: object.userData.itemType,
    intensity: 'intensity' in object ? (object as any).intensity : undefined,
    color: 'color' in object ? (object as any).color.getHexString() : undefined,
    distance: 'distance' in object ? (object as any).distance : undefined,
    decay: 'decay' in object ? (object as any).decay : undefined,
    angle: 'angle' in object ? (object as any).angle : undefined,
    penumbra: 'penumbra' in object ? (object as any).penumbra : undefined,
    groundColor: 'groundColor' in object ? (object as any).groundColor.getHexString() : undefined,
    castShadow: 'castShadow' in object ? (object as any).castShadow : undefined,
    // Models store their original filename so users know which file to re-import
    originalFileName: meta.type === 'model' ? (object.userData.originalFileName as string | undefined) : undefined,
    pose: meta.type === 'puppet' ? getPose(object) : undefined,
  }));
  
  let cameraPosition: [number, number, number] | undefined;
  let cameraTarget: [number, number, number] | undefined;
  
  if (cameraController && cameraController.perspCamera && cameraController.target) {
     cameraPosition = [cameraController.perspCamera.position.x, cameraController.perspCamera.position.y, cameraController.perspCamera.position.z];
     cameraTarget = [cameraController.target.x, cameraController.target.y, cameraController.target.z];
  }
  
  return { 
    objects,
    selectedIds: sceneManager.getSelectedIds(),
    groups: sceneManager.getGroups(),
    camera: cameraState,
    cameraPosition,
    cameraTarget,
    overlays: get(uiStore).overlays,
    shader: {
      active: shaderStore.active,
      params: { ...shaderStore.params[shaderStore.active] }
    }
  };
}

export function applySceneSnapshot(
  snapshot: SceneSnapshot,
  sceneManager: SceneManager,
  objectManager: ObjectManager,
  lightManager: LightManager,
  updateCameraStore?: (updates: Partial<CameraState>) => void,
  cameraController?: any
): string[] {
  const skippedModels: string[] = [];

  const snapshotIds = new Set(snapshot.objects.map(o => o.meta.id));
  const existingObjects = sceneManager.getAllObjects();

  // 0. Restore groups
  const existingGroups = sceneManager.getGroups();
  for (const group of existingGroups) {
    sceneManager.deleteGroup(group.id);
  }
  if (snapshot.groups) {
    for (const group of snapshot.groups) {
      sceneManager.restoreGroup(group);
    }
  }

  // 1. Remove objects that are not in the snapshot
  for (const { id } of existingObjects) {
    if (!snapshotIds.has(id)) {
      sceneManager.removeObject(id);
    }
  }

  // 2. Add or update objects from the snapshot
  for (const snapObj of snapshot.objects) {
    let id = snapObj.meta.id;
    const existing = sceneManager.getObject(id);

    if (existing) {
      // Update existing object
      existing.position.fromArray(snapObj.position);
      existing.rotation.fromArray(snapObj.rotation);
      existing.scale.fromArray(snapObj.scale);
      
      if ('color' in existing && snapObj.color !== undefined) {
        (existing as any).color.setHex(parseInt(snapObj.color, 16));
      }
      if ('intensity' in existing && snapObj.intensity !== undefined) {
        (existing as any).intensity = snapObj.intensity;
      }
      if (snapObj.meta.type === 'puppet' && snapObj.pose) {
        applyPose(existing, snapObj.pose);
      }
      
      existing.updateMatrixWorld();
      
      // Update metadata
      const existingMeta = sceneManager.getMeta(id);
      if (existingMeta) {
         existingMeta.name = snapObj.meta.name;
         existingMeta.visible = snapObj.meta.visible;
         existingMeta.locked = snapObj.meta.locked;
      }
    } else {
      // Add new object
      if (snapObj.meta.type === 'model') {
        const label = snapObj.originalFileName ?? snapObj.meta.name;
        skippedModels.push(label);
        console.warn(`[PerspX] Skipping model "${label}" — re-import the file to restore it.`);
        continue;
      } else if (snapObj.meta.type === 'primitive' && snapObj.itemType) {
        const newId = objectManager.addPrimitive(snapObj.itemType as any, id, snapObj.meta);
        if (newId) id = newId;
      } else if (snapObj.meta.type === 'puppet') {
        const newId = objectManager.addPuppet(id, snapObj.meta, snapObj.pose);
        if (newId) id = newId;
      } else if (snapObj.meta.type === 'light' && snapObj.itemType) {
        const newId = lightManager.addLight({
          type: snapObj.itemType as any,
          intensity: snapObj.intensity ?? 1,
          color: snapObj.color ? parseInt(snapObj.color, 16) : 0xffffff,
          distance: snapObj.distance,
          decay: snapObj.decay,
          angle: snapObj.angle,
          penumbra: snapObj.penumbra,
          groundColor: snapObj.groundColor ? parseInt(snapObj.groundColor, 16) : undefined,
          castShadow: snapObj.castShadow,
          explicitId: id,
          explicitMeta: snapObj.meta
        });
        if (newId) id = newId;
      }

      if (id) {
        const obj = sceneManager.getObject(id);
        if (obj) {
          obj.position.fromArray(snapObj.position);
          obj.rotation.fromArray(snapObj.rotation);
          obj.scale.fromArray(snapObj.scale);
          if ('color' in obj && snapObj.color !== undefined) {
            (obj as any).color.setHex(parseInt(snapObj.color, 16));
          }
          obj.updateMatrixWorld();
        }
      }
    }
  }

  // Restore selection
  sceneManager.deselectAll();
  if (snapshot.selectedIds.length > 0) {
    sceneManager.selectMultiple(snapshot.selectedIds, false);
  }

  // Restore camera state
  if (snapshot.camera && updateCameraStore) {
    if ((snapshot.camera as any).orbitMode === 'snap') {
      (snapshot.camera as any).orbitMode = 'focus';
    }
    updateCameraStore(snapshot.camera);
  }

  // Restore camera position
  if (snapshot.cameraPosition && snapshot.cameraTarget && cameraController) {
    const pos = new Vector3().fromArray(snapshot.cameraPosition);
    const target = new Vector3().fromArray(snapshot.cameraTarget);
    cameraController.applyState(pos, target);
    cameraController.update();
  }

  // Restore overlays
  if (snapshot.overlays) {
    uiStore.update(s => ({ ...s, overlays: snapshot.overlays }));
  }

  // Restore shader
  if (snapshot.shader) {
    if (shaderStore.active !== snapshot.shader.active) {
      setShader(snapshot.shader.active);
    }
    if (snapshot.shader.active !== 'none' && snapshot.shader.params) {
      for (const [key, value] of Object.entries(snapshot.shader.params)) {
        setShaderParam(key, value);
      }
    }
    
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('perspx-shader-changed', {
        detail: { type: snapshot.shader.active, params: snapshot.shader.params }
      }));
    }
  }

  return skippedModels;
}

export function serializeObjects(sceneManager: SceneManager, ids: string[]): SnapshotObject[] {
  const objects: SnapshotObject[] = [];
  for (const id of ids) {
    const obj = sceneManager.getObject(id);
    const meta = sceneManager.getMeta(id);
    if (!obj || !meta) continue;

    objects.push({
      meta,
      position: [obj.position.x, obj.position.y, obj.position.z],
      rotation: [obj.rotation.x, obj.rotation.y, obj.rotation.z],
      scale: [obj.scale.x, obj.scale.y, obj.scale.z],
      itemType: obj.userData.itemType,
      intensity: 'intensity' in obj ? (obj as any).intensity : undefined,
      color: 'color' in obj ? (obj as any).color.getHexString() : undefined,
      pose: meta.type === 'puppet' ? getPose(obj) : undefined,
    });
  }
  return objects;
}

export function pasteObjects(
  objects: SnapshotObject[],
  sceneManager: SceneManager,
  objectManager: ObjectManager,
  lightManager: LightManager,
  isCut = false
): string[] {
  const newIds: string[] = [];

  for (const snapObj of objects) {
    let id: string | null = null;
    
    // We create a fresh meta without the old ID to let the managers assign a new UUID.
    // We also append "(Copy)" to the name if it wasn't cut.
    const { id: _discarded, ...newMeta } = snapObj.meta as any;
    if (!isCut) {
      newMeta.name = `${newMeta.name} (Copy)`;
    }

    if (newMeta.type === 'primitive' && snapObj.itemType) {
      id = objectManager.addPrimitive(snapObj.itemType as any, undefined, newMeta);
    } else if (newMeta.type === 'puppet') {
      id = objectManager.addPuppet(undefined, newMeta, snapObj.pose);
    } else if (newMeta.type === 'light' && snapObj.itemType) {
      id = lightManager.addLight({
        type: snapObj.itemType as any,
        intensity: snapObj.intensity ?? 1,
        color: snapObj.color ? parseInt(snapObj.color, 16) : 0xffffff,
        explicitMeta: newMeta
      });
    }

    if (id) {
      newIds.push(id);
      const obj = sceneManager.getObject(id);
      if (obj) {
        obj.position.fromArray(snapObj.position);
        
        // Offset slightly to make the paste obvious, unless it was cut
        if (!isCut) {
          obj.position.x += 0.5;
          obj.position.z += 0.5;
        }
        
        obj.rotation.fromArray(snapObj.rotation);
        obj.scale.fromArray(snapObj.scale);
        
        if ('color' in obj && snapObj.color !== undefined) {
          (obj as any).color.setHex(parseInt(snapObj.color, 16));
        }
        obj.updateMatrixWorld();
      }
    }
  }

  return newIds;
}
