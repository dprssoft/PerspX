<script lang="ts">
  import { uiStore } from '$lib/stores/ui';
  
  let activeVPIndex = $state<number | null>(null);
  
  function handlePointerDown(e: PointerEvent, index: number) {
    if (e.button !== 0) return;
    e.preventDefault();
    activeVPIndex = index;
    
    const svgNode = (e.currentTarget as SVGElement).closest('svg');
    if (!svgNode) return;
    const rect = svgNode.getBoundingClientRect();
    
    const onPointerMove = (moveEvent: PointerEvent) => {
      if (activeVPIndex === null) return;
      
      let x = (moveEvent.clientX - rect.left) / rect.width;
      let y = (moveEvent.clientY - rect.top) / rect.height;
      
      // Update store
      uiStore.update(s => {
        const mode = s.perspectiveGuides.mode;
        const newVPs = [...s.perspectiveGuides.vanishingPoints];
        newVPs[activeVPIndex!] = { x, y };
        
        // Handle horizon sync
        if (mode === '1pt') {
          s.perspectiveGuides.horizonY = y;
        } else if (mode === '2pt' || mode === '3pt') {
          if (activeVPIndex === 0 || activeVPIndex === 1) {
            // VP1 and VP2 are on the horizon
            s.perspectiveGuides.horizonY = y;
            newVPs[0].y = y;
            newVPs[1].y = y;
          }
        }
        
        s.perspectiveGuides.vanishingPoints = newVPs;
        return s;
      });
      
      window.dispatchEvent(new CustomEvent('perspx-request-render'));
    };
    
    const onPointerUp = () => {
      activeVPIndex = null;
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
    };
    
    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);
  }

  let mode = $derived($uiStore.perspectiveGuides.mode);
  let vps = $derived($uiStore.perspectiveGuides.vanishingPoints);
  let numVPs = $derived(mode === '1pt' ? 1 : mode === '2pt' ? 2 : mode === '3pt' ? 3 : 0);
  let isActive = $derived(mode !== 'disabled');

  let width = $state(typeof window !== 'undefined' ? window.innerWidth : 1000);
  let height = $state(typeof window !== 'undefined' ? window.innerHeight : 1000);

  let svgElement: SVGSVGElement;

  $effect(() => {
    if (!svgElement) return;
    
    const observer = new ResizeObserver((entries) => {
      for (const entry of entries) {
        if (entry.target === svgElement) {
          width = entry.contentRect.width;
          height = entry.contentRect.height;
        }
      }
    });
    
    observer.observe(svgElement);
    
    // Initial size
    const rect = svgElement.getBoundingClientRect();
    width = rect.width;
    height = rect.height;
    
    return () => {
      observer.disconnect();
    };
  });
</script>

{#if isActive}
  <svg class="vp-overlay" bind:this={svgElement}>
    {#each vps as vp, i}
      {#if i < numVPs}
        <g 
          class="vp-handle {activeVPIndex === i ? 'active' : ''}" 
          transform="translate({vp.x * width}, {vp.y * height})"
          onpointerdown={(e) => handlePointerDown(e, i)}
        >
          <circle r="12" class="hit-area" />
          <circle r="6" class="visual-handle" />
          <path d="M-6,0 L6,0 M0,-6 L0,6" class="crosshair" />
        </g>
      {/if}
    {/each}
  </svg>
{/if}

<style>
  .vp-overlay {
    position: absolute;
    top: 0;
    left: 0;
    width: 100%;
    height: 100%;
    pointer-events: none;
    z-index: 10;
  }

  .vp-handle {
    pointer-events: auto;
    cursor: move;
  }

  .hit-area {
    fill: transparent;
  }

  .visual-handle {
    fill: rgba(30, 30, 30, 0.8);
    stroke: var(--color-accent);
    stroke-width: 2;
    transition: r 0.1s;
  }

  .crosshair {
    stroke: var(--color-accent);
    stroke-width: 1.5;
  }

  .vp-handle:hover .visual-handle, .vp-handle.active .visual-handle {
    r: 8;
    fill: var(--color-accent);
  }
  
  .vp-handle:hover .crosshair, .vp-handle.active .crosshair {
    stroke: #fff;
  }
</style>
