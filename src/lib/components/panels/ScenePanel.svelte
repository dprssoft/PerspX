<script lang="ts">
  import Panel from './Panel.svelte';
  import ContextMenu from '$lib/components/ui/ContextMenu.svelte';
  import { formatShortcut, matchShortcut } from '$lib/stores/shortcuts.svelte';
  import { sceneStore } from '$lib/stores/scene';
  import type { SceneManager } from '$lib/core/scene';
  import type { CameraController } from '$lib/camera/camera-controller';
  import visibleSvg from '$lib/assets/visible.svg?raw';
  import invisibleSvg from '$lib/assets/invisible.svg?raw';
  import trashSvg from '$lib/assets/trashbin.svg?raw';
  import lightsSvg from '$lib/assets/lights.svg?raw';
  import renameSvg from '$lib/assets/rename.svg?raw';
  import duplicateSvg from '$lib/assets/duplicate.svg?raw';
  import { tick } from 'svelte';

  interface Props {
    sceneManager: SceneManager | undefined;
    cameraController: CameraController | undefined;
  }
  let { sceneManager, cameraController }: Props = $props();

  // --- Context menu state ---
  let contextMenu = $state<{ x: number; y: number; id: string } | null>(null);

  // --- Inline rename state ---
  let renamingId = $state<string | null>(null);
  let renameValue = $state('');
  let renameInputEl = $state<HTMLInputElement | undefined>();

  // --- Multi-selection + click vs double-click state ---
  let anchorId = $state<string | null>(null);          // Shift range-select anchor
  let clickTimer: ReturnType<typeof setTimeout> | null = null; // dblclick guard

  function handleItemClick(id: string, e: MouseEvent) {
    if (clickTimer) clearTimeout(clickTimer);

    const isCtrl  = e.ctrlKey || e.metaKey;
    const isShift = e.shiftKey;

    clickTimer = setTimeout(() => {
      clickTimer = null;

      if (isCtrl) {
        // Ctrl: toggle this item without touching others
        if ($sceneStore.selectedIds.includes(id)) {
          sceneManager?.deselect(id);
        } else {
          sceneManager?.select(id, true); // additive
          anchorId = id;
        }
      } else if (isShift && anchorId) {
        // Shift: range-select from anchor to clicked item
        const ids = $sceneStore.objects.map(o => o.id);
        const a = ids.indexOf(anchorId);
        const b = ids.indexOf(id);
        if (a !== -1 && b !== -1) {
          const rangeIds = ids.slice(Math.min(a, b), Math.max(a, b) + 1);
          sceneManager?.selectMultiple(rangeIds, false);
        }
      } else {
        // Plain click: single select + set anchor
        sceneManager?.select(id, false);
        anchorId = id;
      }
    }, 180);
  }

  function focusObject(id: string) {
    if (clickTimer) { clearTimeout(clickTimer); clickTimer = null; }
    const meta = sceneManager?.getMeta(id);
    if (meta?.visible === false) return;
    // Single-select + set anchor
    sceneManager?.select(id, false);
    anchorId = id;
    // Focus camera
    const obj = sceneManager?.getObject(id);
    if (obj && cameraController) {
      cameraController.focusOn(obj);
    }
  }


  function toggleVisibility(id: string, e: MouseEvent) {
    e.stopPropagation();
    const obj = sceneManager?.getObject(id);
    const meta = sceneManager?.getMeta(id);
    if (obj && meta && sceneManager) {
      sceneManager.setVisibility(id, !meta.visible);
      // Deselect the object if it just became hidden
      if (!meta.visible && sceneManager.isSelected(id)) {
        sceneManager.deselect(id);
      }
      sceneStore.update(s => s);
      window.dispatchEvent(new CustomEvent('perspx-request-render'));
    }
  }

  function deleteObject(id: string, e: MouseEvent) {
    e.stopPropagation();
    sceneManager?.removeObject(id);
  }

  function getIcon(type: string): string {
    switch (type) {
      case 'light': return lightsSvg;
      case 'model': return '⬡';
      case 'puppet': return '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="4" r="2"/><path d="M12 7v7"/><path d="M7 9l5 1 5-1"/><path d="M9 21l3-7 3 7"/></svg>';
      default: return '⬡';
    }
  }

  function toggleGroupSelection(groupId: string) {
    if (!sceneManager) return;
    const members = sceneManager.getMembersOfGroup(groupId);
    if (members.length === 0) return;
    
    // Check if all members are selected
    const allSelected = members.every(id => sceneManager!.isSelected(id));
    if (allSelected) {
      for (const id of members) {
        sceneManager!.deselect(id);
      }
    } else {
      sceneManager!.selectMultiple(members, true); // additive
    }
  }

  let dragOverGroupId = $state<string | null>(null);
  let dragOverGroupPosition = $state<'top' | 'middle' | 'bottom' | null>(null);
  let dragOverRoot = $state(false);
  let dragOverItemId = $state<string | null>(null);
  let dragOverItemPosition = $state<'top' | 'bottom' | null>(null);

  function onDragOverGroup(e: DragEvent, groupId: string) {
    e.preventDefault();
    e.stopPropagation();
    dragOverGroupId = groupId;
    dragOverRoot = false;
    
    const target = e.currentTarget as HTMLElement;
    const rect = target.getBoundingClientRect();
    const y = e.clientY - rect.top;
    
    if (y < rect.height * 0.25) dragOverGroupPosition = 'top';
    else if (y > rect.height * 0.75) dragOverGroupPosition = 'bottom';
    else dragOverGroupPosition = 'middle';
  }

  function onDragLeaveGroup(e: DragEvent, groupId: string) {
    if (dragOverGroupId === groupId) {
      dragOverGroupId = null;
      dragOverGroupPosition = null;
    }
  }

  function onDropToGroup(e: DragEvent, groupId: string) {
    e.preventDefault();
    e.stopPropagation();
    const position = dragOverGroupPosition;
    dragOverGroupId = null;
    dragOverGroupPosition = null;
    
    const objectId = e.dataTransfer?.getData('text/plain');
    const isGroup = e.dataTransfer?.getData('application/x-group') === 'true';

    if (objectId && objectId !== groupId) {
      if (position === 'middle' && !isGroup) {
        sceneManager?.moveToGroup(objectId, groupId);
      } else if (position === 'top') {
        sceneManager?.moveRootItemBefore(objectId, groupId);
      } else if (position === 'bottom') {
        sceneManager?.moveRootItemAfter(objectId, groupId);
      }
      window.dispatchEvent(new CustomEvent('perspx-history-commit'));
    }
  }

  function onDragOverRoot(e: DragEvent) {
    e.preventDefault();
    if (dragOverGroupId === null) {
      dragOverRoot = true;
    }
  }

  function onDragLeaveRoot(e: DragEvent) {
    dragOverRoot = false;
  }

  function onDropToRoot(e: DragEvent) {
    e.preventDefault();
    dragOverRoot = false;
    const objectId = e.dataTransfer?.getData('text/plain');
    if (objectId) {
      sceneManager?.moveToGroup(objectId, undefined);
      window.dispatchEvent(new CustomEvent('perspx-history-commit'));
    }
  }

  function onDragOverItem(e: DragEvent, id: string) {
    e.preventDefault();
    e.stopPropagation();
    dragOverRoot = false;
    dragOverGroupId = null;
    dragOverItemId = id;
    
    const target = e.currentTarget as HTMLElement;
    const rect = target.getBoundingClientRect();
    const y = e.clientY - rect.top;
    dragOverItemPosition = (y < rect.height / 2) ? 'top' : 'bottom';
  }

  function onDragLeaveItem(e: DragEvent, id: string) {
    if (dragOverItemId === id) {
      dragOverItemId = null;
      dragOverItemPosition = null;
    }
  }

  function onDropToItem(e: DragEvent, targetId: string) {
    e.preventDefault();
    e.stopPropagation();
    
    const position = dragOverItemPosition;
    dragOverItemId = null;
    dragOverItemPosition = null;

    const objectId = e.dataTransfer?.getData('text/plain');
    const isGroup = e.dataTransfer?.getData('application/x-group') === 'true';
    if (objectId && objectId !== targetId) {
      if (isGroup) {
         if (position === 'top') sceneManager?.moveRootItemBefore(objectId, targetId);
         else sceneManager?.moveRootItemAfter(objectId, targetId);
      } else {
         if (position === 'top') sceneManager?.moveObjectBefore(objectId, targetId);
         else sceneManager?.moveObjectAfter(objectId, targetId);
      }
      window.dispatchEvent(new CustomEvent('perspx-history-commit'));
    }
  }

  // --- Right-click context menu ---
  function openContextMenu(id: string, e: MouseEvent) {
    e.preventDefault();
    e.stopPropagation();
    // If right-clicking an item not in the current selection, single-select it.
    // If it's already part of a multi-selection, keep the selection intact.
    if (!$sceneStore.selectedIds.includes(id)) {
      sceneManager?.select(id, false);
      anchorId = id;
    }
    contextMenu = { x: e.clientX, y: e.clientY, id };
  }

  function closeContextMenu() {
    contextMenu = null;
  }


  function getContextItems() {
    const isMulti = $sceneStore.selectedIds.length > 1;
    const items: { id: string; label: string; icon?: string; shortcut?: string; divider?: boolean; danger?: boolean }[] = [];
    if (!isMulti) {
      items.push({ id: 'rename',    label: 'Rename',    icon: renameSvg, shortcut: formatShortcut('rename') });
    }
    const n = $sceneStore.selectedIds.length;
    items.push({ id: 'duplicate', label: isMulti ? `Duplicate ${n} objects` : 'Duplicate', icon: duplicateSvg, shortcut: formatShortcut('duplicate') });
    
    items.push({ id: '__div1__',  label: '',          divider: true });
    items.push({ id: 'new_group', label: 'New Group with Selected' });
    
    let anyInGroup = false;
    for (const sid of $sceneStore.selectedIds) {
       const m = sceneManager?.getMeta(sid);
       if (m?.groupId) { anyInGroup = true; break; }
    }
    if (anyInGroup) {
      items.push({ id: 'remove_from_group', label: 'Remove from Group' });
    }

    items.push({ id: '__div2__',   label: '',          divider: true });
    items.push({ id: 'delete', label: isMulti ? `Delete ${n} objects` : 'Delete', icon: trashSvg, danger: true });
    return items;
  }

  function handleContextAction(action: string) {
    const id = contextMenu?.id;
    if (!id) return;
    closeContextMenu();

    if (action.startsWith('move_to_group_')) {
      const gid = action.substring('move_to_group_'.length);
      const selectedIds = [...$sceneStore.selectedIds];
      for (const sid of selectedIds) {
        sceneManager?.moveToGroup(sid, gid);
      }
      window.dispatchEvent(new CustomEvent('perspx-history-commit'));
      return;
    }

    switch (action) {
      case 'rename':
        startRename(id);
        break;
      case 'duplicate': {
        const selectedIds = $sceneStore.selectedIds;
        const targetIds = selectedIds.includes(id) ? selectedIds : [id];
        const newIds: string[] = [];
        for (const tid of targetIds) {
          const newId = sceneManager?.duplicateObject(tid);
          if (newId) newIds.push(newId);
        }
        if (newIds.length > 0) sceneManager?.selectMultiple(newIds, false);
        window.dispatchEvent(new CustomEvent('perspx-history-commit'));
        break;
      }
      case 'new_group': {
        const selectedIds = [...$sceneStore.selectedIds];
        if (selectedIds.length > 0) {
          const gid = sceneManager?.createGroup('New Group', selectedIds[0]);
          if (gid) {
            for (const sid of selectedIds) {
              sceneManager?.moveToGroup(sid, gid);
            }
            window.dispatchEvent(new CustomEvent('perspx-history-commit'));
          }
        }
        break;
      }
      case 'remove_from_group': {
        const selectedIds = [...$sceneStore.selectedIds];
        for (const sid of selectedIds) {
          sceneManager?.moveToGroup(sid, undefined);
        }
        window.dispatchEvent(new CustomEvent('perspx-history-commit'));
        break;
      }
      case 'delete': {
        // Delete all selected items
        const toDelete = [...$sceneStore.selectedIds];
        for (const sid of toDelete) sceneManager?.removeObject(sid);
        anchorId = null;
        break;
      }
    }
  }

  // --- Rename logic ---
  async function startRename(id: string) {
    const meta = sceneManager?.getMeta(id);
    if (!meta) return;
    renamingId = id;
    renameValue = meta.name;
    await tick();
    renameInputEl?.focus();
    renameInputEl?.select();
  }

  function commitRename() {
    if (renamingId) {
      sceneManager?.renameObject(renamingId, renameValue);
    }
    renamingId = null;
  }

  function cancelRename() {
    renamingId = null;
  }

  function handleRenameKeydown(e: KeyboardEvent) {
    if (e.key === 'Enter') {
      e.preventDefault();
      commitRename();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      cancelRename();
    }
  }

  $effect(() => {
    const handleSceneShortcuts = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      if (matchShortcut(e, 'rename')) {
        e.preventDefault();
        const selectedIds = $sceneStore.selectedIds;
        if (selectedIds.length === 1) {
          startRename(selectedIds[0]);
        }
      }
    };
    window.addEventListener('keydown', handleSceneShortcuts);
    return () => window.removeEventListener('keydown', handleSceneShortcuts);
  });

  $effect(() => {
    const selectedIds = $sceneStore.selectedIds;
    if (selectedIds.length > 0) {
      const firstId = selectedIds[0];
      const el = document.querySelector(`.scene-list [data-id="${firstId}"]`);
      if (el) {
        el.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
      }
    }
  });
</script>

<Panel title="Scene" maxHeight="250px">
  <div 
    class="scene-list"
    class:drag-over-root={dragOverRoot}
    ondragover={onDragOverRoot}
    ondragleave={onDragLeaveRoot}
    ondrop={onDropToRoot}
  >
    {#if $sceneStore.rootOrder}
      {#each $sceneStore.rootOrder as rootId (rootId)}
        {@const group = $sceneStore.groups.find(g => g.id === rootId)}
        {#if group}
          <div class="group-container">
            <div 
              class="group-header"
              class:drag-over-top={dragOverGroupId === group.id && dragOverGroupPosition === 'top'}
              class:drag-over-bottom={dragOverGroupId === group.id && dragOverGroupPosition === 'bottom'}
              class:drag-over-middle={dragOverGroupId === group.id && dragOverGroupPosition === 'middle'}
              draggable="true"
              onclick={() => toggleGroupSelection(group.id)}
              ondragstart={(e) => { e.dataTransfer?.setData('text/plain', group.id); e.dataTransfer?.setData('application/x-group', 'true'); }}
              ondragover={(e) => onDragOverGroup(e, group.id)}
              ondragleave={(e) => onDragLeaveGroup(e, group.id)}
              ondrop={(e) => onDropToGroup(e, group.id)}
            >
              <button class="collapse-btn" onclick={(e) => { e.stopPropagation(); sceneManager?.setGroupCollapsed(group.id, !group.collapsed); }}>
                 <span style="display:inline-block; transition: transform 0.2s;" style:transform={group.collapsed ? 'rotate(-90deg)' : 'rotate(0deg)'}>▼</span>
              </button>
              <span class="scene-name">{group.name}</span>
              <button class="vis-btn" onclick={(e) => { e.stopPropagation(); sceneManager?.setGroupVisible(group.id, !group.visible); window.dispatchEvent(new CustomEvent('perspx-request-render')); }}>
                {#if group.visible !== false}
                  {@html visibleSvg}
                {:else}
                  {@html invisibleSvg}
                {/if}
              </button>
              <button class="vis-btn" onclick={(e) => { e.stopPropagation(); sceneManager?.deleteGroup(group.id); window.dispatchEvent(new CustomEvent('perspx-history-commit')); }}>
                {@html trashSvg}
              </button>
            </div>

            {#if !group.collapsed}
              <div class="group-members">
                {#each $sceneStore.objects.filter(o => o.meta.groupId === group.id) as { id, meta } (id)}
                  {@render sceneItem(id, meta, true)}
                {/each}
              </div>
            {/if}
          </div>
        {:else}
          {@const obj = $sceneStore.objects.find(o => o.id === rootId)}
          {#if obj}
            {@render sceneItem(obj.id, obj.meta, false)}
          {/if}
        {/if}
      {/each}
    {/if}

    {#if $sceneStore.objects.length === 0}
      <p class="empty-hint">No objects in scene.<br>Add one from the Library.</p>
    {/if}
  </div>
</Panel>

{#snippet sceneItem(id: string, meta: any, indented: boolean)}
  <!-- svelte-ignore a11y_click_events_have_key_events -->
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div
    class="scene-item"
    class:selected={$sceneStore.selectedIds.includes(id)}
    class:indented={indented}
    class:drag-over-top={dragOverItemId === id && dragOverItemPosition === 'top'}
    class:drag-over-bottom={dragOverItemId === id && dragOverItemPosition === 'bottom'}
    data-id={id}
    draggable="true"
    ondragover={(e) => onDragOverItem(e, id)}
    ondragleave={(e) => onDragLeaveItem(e, id)}
    ondrop={(e) => onDropToItem(e, id)}
    ondragstart={(e) => {
      e.dataTransfer?.setData('text/plain', id);
    }}
    title="Click to select · Ctrl+Click to toggle · Shift+Click to range · Double-click to focus"
    onclick={(e) => handleItemClick(id, e)}
    ondblclick={() => focusObject(id)}
    oncontextmenu={(e) => openContextMenu(id, e)}
  >
    <span class="scene-icon">{@html getIcon(meta.type)}</span>

    {#if renamingId === id}
      <input
        class="rename-input"
        bind:this={renameInputEl}
        bind:value={renameValue}
        onblur={commitRename}
        onkeydown={handleRenameKeydown}
        onclick={(e) => e.stopPropagation()}
      />
    {:else}
      <span class="scene-name">{meta.name}</span>
    {/if}

    <button
      class="vis-btn"
      class:dimmed={meta.visible === false}
      title="Toggle visibility"
      onclick={(e) => toggleVisibility(id, e)}
    >
      {#if meta.visible !== false}
        {@html visibleSvg}
      {:else}
        {@html invisibleSvg}
      {/if}
    </button>
    <button
      class="vis-btn"
      title="Delete object"
      onclick={(e) => deleteObject(id, e)}
    >
      {@html trashSvg}
    </button>
  </div>
{/snippet}

{#if contextMenu}
  <ContextMenu
    x={contextMenu.x}
    y={contextMenu.y}
    items={getContextItems()}
    onSelect={handleContextAction}
    onClose={closeContextMenu}
  />
{/if}

<style>
  .scene-list {
    display: flex;
    flex-direction: column;
    gap: 2px;
    overflow-y: auto;
    overflow-x: hidden;
  }

  .group-container {
    display: flex;
    flex-direction: column;
  }

  .group-header {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 6px 8px;
    background: rgba(255, 255, 255, 0.03);
    border-radius: 4px;
    cursor: pointer;
    font-size: 13px;
    color: var(--color-text-muted);
    font-weight: 500;
    margin-bottom: 2px;
  }

  .group-header:hover {
    background: rgba(255, 255, 255, 0.08);
    color: var(--color-text);
  }

  .group-header.drag-over-middle {
    background: rgba(255, 255, 255, 0.15);
    border: 1px dashed var(--color-accent);
    margin: -1px; /* offset border to prevent layout shift */
  }

  .group-header.drag-over-top {
    border-top: 2px solid var(--color-accent);
    margin-top: -2px;
  }

  .group-header.drag-over-bottom {
    border-bottom: 2px solid var(--color-accent);
    margin-bottom: -2px;
  }

  .scene-list.drag-over-root {
    background: rgba(255, 255, 255, 0.02);
    border-radius: 4px;
    outline: 1px dashed rgba(255, 255, 255, 0.2);
    outline-offset: -1px;
  }

  .scene-item.drag-over-top {
    border-top: 2px solid var(--color-accent);
    margin-top: -2px;
  }

  .scene-item.drag-over-bottom {
    border-bottom: 2px solid var(--color-accent);
    margin-bottom: -2px;
  }

  .collapse-btn {
    background: none;
    border: none;
    color: inherit;
    cursor: pointer;
    font-size: 10px;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 2px;
    width: 16px;
  }

  .group-members {
    display: flex;
    flex-direction: column;
    gap: 2px;
    margin-left: 8px;
    border-left: 2px solid rgba(255, 255, 255, 0.1);
    padding-left: 4px;
    margin-bottom: 4px;
  }

  .scene-item {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 6px 8px;
    border-radius: 4px;
    cursor: pointer;
    transition: background 0.12s;
    width: 100%;
    background: transparent;
    border: 1px solid transparent;
    color: var(--color-text-muted);
    font-size: 13px;
    user-select: none;
  }

  .scene-item:hover {
    background: var(--color-surface-hover);
    color: var(--color-text);
  }

  .scene-item.selected {
    background: var(--color-surface-active);
    border-color: var(--color-accent);
    color: var(--color-text);
  }

  .scene-icon {
    font-size: 14px;
    flex-shrink: 0;
    display: inline-flex;
    align-items: center;
    justify-content: center;
  }

  .scene-icon :global(svg) {
    width: 14px;
    height: 14px;
    fill: currentColor;
  }

  .scene-name {
    flex: 1;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-size: 12px;
  }

  .rename-input {
    flex: 1;
    background: var(--color-bg);
    border: 1px solid var(--color-accent);
    border-radius: 3px;
    color: var(--color-text);
    font-size: 12px;
    font-family: inherit;
    padding: 1px 5px;
    outline: none;
    min-width: 0;
    box-shadow: 0 0 0 2px var(--color-accent-muted);
  }

  .vis-btn {
    background: none;
    border: none;
    cursor: pointer;
    opacity: 0.8;
    color: var(--color-text-muted);
    padding: 0 4px;
    transition: all 0.15s;
    display: flex;
    align-items: center;
    justify-content: center;
  }

  .vis-btn.dimmed {
    opacity: 0.15;
  }

  .vis-btn:hover {
    opacity: 1;
    color: var(--color-text);
  }

  .vis-btn :global(svg) {
    width: 14px;
    height: 14px;
    display: block;
  }

  .empty-hint {
    font-size: 11px;
    color: #666;
    text-align: center;
    padding: 12px 0;
    line-height: 1.6;
    margin: 0;
  }
</style>
