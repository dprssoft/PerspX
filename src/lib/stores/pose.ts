import { writable } from 'svelte/store';
import type { PoseSystem } from '$lib/objects/puppet/pose-system';

export interface PoseSelection {
  puppetId: string;
  joint: string;
}

export interface PoseState {
  /** Joint currently being posed (sub-selection inside a selected puppet). */
  active: PoseSelection | null;
  /** Keep feet planted when the hips are moved or rotated. */
  pinFeet: boolean;
}

export const poseStore = writable<PoseState>({ active: null, pinFeet: true });

let system: PoseSystem | null = null;

export function registerPoseSystem(s: PoseSystem | null) {
  system = s;
}

export function getPoseSystem(): PoseSystem | null {
  return system;
}
