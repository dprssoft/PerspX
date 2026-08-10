import { writable } from 'svelte/store';
import type { Object3D } from 'three';
import type { SceneObjectMeta, SceneManager, SceneGroup } from '../core/scene';

export interface SceneState {
  objects: Array<{ id: string; object: Object3D; meta: SceneObjectMeta }>;
  selectedIds: string[];
  groups: SceneGroup[];
}

export const sceneStore = writable<SceneState>({
  objects: [],
  selectedIds: [],
  groups: []
});

export function bindSceneManager(manager: SceneManager, onDirty?: () => void) {
  // Set initial state
  sceneStore.set({
    objects: manager.getAllObjects(),
    selectedIds: manager.getSelectedIds(),
    groups: manager.getGroups()
  });

  // Update store on any scene changes and notify the render loop
  const updateState = () => {
    sceneStore.set({
      objects: manager.getAllObjects(),
      selectedIds: manager.getSelectedIds(),
      groups: manager.getGroups()
    });
    onDirty?.();
  };

  manager.on('object-added', updateState);
  manager.on('object-removed', updateState);
  manager.on('selection-changed', updateState);
  manager.on('object-updated', updateState);
  manager.on('group-changed', updateState);
}
