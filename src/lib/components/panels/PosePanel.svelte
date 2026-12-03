<script lang="ts">
  import type { Object3D } from 'three';
  import ScrubInput from './ScrubInput.svelte';
  import { poseStore, getPoseSystem } from '$lib/stores/pose';
  import { uiStore } from '$lib/stores/ui';
  import { RIG_BY_NAME, JOINT_GROUPS, IK_CHAINS, type Range } from '$lib/objects/puppet/rig-definition';
  import { POSE_PRESETS, HAND_PRESETS } from '$lib/objects/puppet/pose-presets';

  interface Props {
    puppetId: string;
    puppet: Object3D;
    tick: number;
  }
  let { puppetId, puppet, tick }: Props = $props();

  const AXES = ['x', 'y', 'z'] as const;
  const sys = () => getPoseSystem();

  let activeJoint = $derived($poseStore.active?.puppetId === puppetId ? $poseStore.active.joint : null);
  let def = $derived(activeJoint ? RIG_BY_NAME[activeJoint] : null);
  let limitsOn = $derived.by(() => {
    void tick;
    return puppet.userData.limitsEnabled !== false;
  });

  function axisRange(axis: 0 | 1 | 2): [number, number] | null {
    if (!def) return null;
    const r: Range = def.limits[AXES[axis]];
    if (r === null) return null;
    return limitsOn ? r : [-180, 180];
  }

  let hint = $derived.by(() => {
    if (!activeJoint) return 'Drag any body part to pose it: hands and feet pull the whole limb, the hips move the body. Esc selects the whole figure again.';
    const isHand = activeJoint.startsWith('hand');
    if (IK_CHAINS[activeJoint]) {
      return `Drag the ${isHand ? 'hand' : 'foot'} and the ${isHand ? 'arm' : 'leg'} follows. Rotate tool (R) shows rings to turn the ${isHand ? 'wrist' : 'ankle'}.`;
    }
    if (activeJoint === 'pelvis') {
      return `Drag the hips to move the body${$poseStore.pinFeet ? ' with the feet planted' : ''}. Rotate tool (R) shows rings to turn them.`;
    }
    return 'Drag the part to swing it. Rotate tool (R) shows rings for exact angles and twist. [ ] parent/child, \\ other side, M mirror.';
  });

  function onJointPick(e: Event) {
    const value = (e.target as HTMLSelectElement).value;
    if (value) sys()?.selectJoint(puppetId, value);
    else sys()?.clearJoint();
  }

  function onPresetPick(e: Event) {
    const el = e.target as HTMLSelectElement;
    if (el.value) sys()?.applyPreset(el.value);
    el.value = '';
  }
</script>

<div class="prop-section">
  <div class="prop-title">Pose</div>

  <div class="prop-row">
    <!-- svelte-ignore a11y_label_has_associated_control -->
    <label>Joint</label>
    <select class="pi full" value={activeJoint ?? ''} onchange={onJointPick}>
      <option value="">Whole figure</option>
      {#each JOINT_GROUPS as group}
        <optgroup label={group.label}>
          {#each group.joints as j}
            <option value={j}>{RIG_BY_NAME[j].label}</option>
          {/each}
        </optgroup>
      {/each}
    </select>
  </div>

  {#if def}
    <div class="prop-row">
      <!-- svelte-ignore a11y_label_has_associated_control -->
      <label>
        Rotation °
        <button class="reset-btn" onclick={() => sys()?.resetActiveJoint()} title="Reset joint (Alt+R)">⟲</button>
      </label>
      <div class="xyz">
        {#each [0, 1, 2] as const as axis}
          {@const range = axisRange(axis)}
          {#if range}
            <ScrubInput class="pi {AXES[axis]}" step={1} slider={true} min={range[0]} max={range[1]} {tick}
              getValue={() => sys()?.getJointDegrees()?.[axis] ?? 0}
              oninput={(v) => sys()?.setJointAxis(axis, v)}
              onchange={() => sys()?.commit()} />
          {:else}
            <input class="pi {AXES[axis]} locked" value="—" disabled title="This axis is locked for this joint" />
          {/if}
        {/each}
      </div>
    </div>

    <div class="prop-row">
      <!-- svelte-ignore a11y_label_has_associated_control -->
      <label>Go to</label>
      <div class="btn-row">
        <button class="chip" onclick={() => sys()?.selectRelative('parent')} disabled={!def.parent} title="Parent joint ( [ )">Parent</button>
        <button class="chip" onclick={() => sys()?.selectRelative('child')} title="Child joint ( ] )">Child</button>
        <button class="chip" onclick={() => sys()?.selectRelative('opposite')} disabled={!def.mirror} title="Same joint on the other side ( \ )">Other side</button>
      </div>
    </div>
  {/if}

  <p class="hint">{hint}</p>

  <div class="prop-row">
    <!-- svelte-ignore a11y_label_has_associated_control -->
    <label>Preset</label>
    <select class="pi full" onchange={onPresetPick}>
      <option value="">Choose a pose…</option>
      {#each POSE_PRESETS as p}
        <option value={p.id}>{p.label}</option>
      {/each}
    </select>
  </div>

  <div class="prop-row">
    <!-- svelte-ignore a11y_label_has_associated_control -->
    <label>Hands</label>
    <div class="btn-row">
      {#each HAND_PRESETS as h}
        <button class="chip" onclick={() => sys()?.applyHandPreset(h.id)}>{h.label}</button>
      {/each}
    </div>
  </div>

  <div class="prop-row">
    <!-- svelte-ignore a11y_label_has_associated_control -->
    <label>Mirror</label>
    <div class="btn-row">
      <button class="chip" onclick={() => sys()?.mirror('L')} title="Copy the left side's pose to the right">L → R</button>
      <button class="chip" onclick={() => sys()?.mirror('R')} title="Copy the right side's pose to the left">R → L</button>
      <button class="chip" onclick={() => sys()?.flip()} title="Swap left and right (M with no side joint selected)">Flip</button>
    </div>
  </div>

  <div class="prop-row">
    <!-- svelte-ignore a11y_label_has_associated_control -->
    <label>Options</label>
    <div class="checks">
      <label class="check">
        <input type="checkbox" checked={limitsOn} onchange={(e) => sys()?.setLimitsEnabled((e.target as HTMLInputElement).checked)} />
        Joint limits
      </label>
      <label class="check">
        <input type="checkbox" checked={$poseStore.pinFeet} onchange={(e) => poseStore.update((s) => ({ ...s, pinFeet: (e.target as HTMLInputElement).checked }))} />
        Pin feet
      </label>
    </div>
  </div>

  <button class="chip wide" onclick={() => sys()?.resetPose()}>Reset pose</button>
</div>

<style>
  .prop-section {
    margin-bottom: 12px;
  }

  .prop-title {
    font-size: 10px;
    font-weight: 700;
    color: var(--color-text-dim);
    text-transform: uppercase;
    letter-spacing: 0.7px;
    margin-bottom: 8px;
  }

  .prop-row {
    display: flex;
    align-items: center;
    gap: 8px;
    margin-bottom: 5px;
  }

  label {
    font-size: 11px;
    color: var(--color-text-muted);
    width: 90px;
    flex-shrink: 0;
    display: flex;
    align-items: center;
    gap: 4px;
  }

  .reset-btn {
    background: none;
    border: none;
    color: var(--color-text-muted);
    cursor: pointer;
    font-size: 14px;
    padding: 0 4px;
    border-radius: 4px;
    margin-left: 4px;
  }
  .reset-btn:hover { color: var(--color-text); background: var(--color-surface-hover); }

  .xyz {
    display: flex;
    gap: 3px;
    flex: 1;
    min-width: 0;
  }

  .locked {
    text-align: center;
    opacity: 0.45;
    cursor: not-allowed;
  }

  .btn-row {
    display: flex;
    flex-wrap: wrap;
    gap: 4px;
    flex: 1;
  }

  .chip {
    background: var(--color-bg);
    border: 1px solid var(--color-border);
    border-radius: 4px;
    color: var(--color-text);
    font-size: 11px;
    padding: 3px 7px;
    cursor: pointer;
    transition: background 0.15s, border-color 0.15s;
  }
  .chip:hover:not(:disabled) {
    background: var(--color-surface-hover);
    border-color: var(--color-accent);
  }
  .chip:disabled {
    opacity: 0.4;
    cursor: default;
  }
  .chip.wide {
    width: 100%;
    margin-top: 4px;
    padding: 5px 7px;
  }

  .checks {
    display: flex;
    flex-wrap: wrap;
    gap: 10px;
    flex: 1;
  }
  .check {
    width: auto;
    cursor: pointer;
    color: var(--color-text);
  }

  .hint {
    font-size: 11px;
    line-height: 1.4;
    color: var(--color-text-muted);
    margin: 4px 0 8px;
  }

  select.pi {
    cursor: pointer;
  }

  @media (max-width: 767px) {
    .prop-row {
      flex-direction: column;
      align-items: stretch;
      gap: 6px;
      margin-bottom: 14px;
    }
    .xyz {
      flex-direction: column;
      gap: 6px;
    }
    label {
      width: auto;
      margin-bottom: 2px;
    }
  }
</style>
