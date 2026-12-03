import type { PoseDegrees } from './pose';

/**
 * Named starting poses. Angles are local Euler XYZ in degrees (see rig-definition.ts
 * for axis conventions): unspecified joints stay at rest.
 */
export const POSE_PRESETS: Array<{ id: string; label: string; pose: PoseDegrees }> = [
  { id: 'stand', label: 'Stand', pose: { joints: {} } },
  {
    id: 't-pose',
    label: 'T-pose',
    pose: { joints: { 'upperArm.L': [0, 0, 90], 'upperArm.R': [0, 0, -90] } },
  },
  {
    id: 'a-pose',
    label: 'A-pose',
    pose: { joints: { 'upperArm.L': [0, 0, 45], 'upperArm.R': [0, 0, -45] } },
  },
  {
    id: 'contrapposto',
    label: 'Contrapposto',
    pose: {
      pelvisOffset: [-0.03, 0, 0],
      joints: {
        pelvis: [0, 6, -5],
        spine: [0, -5, 7],
        neck: [0, 6, -2],
        head: [3, 8, 0],
        'upperArm.L': [6, 0, 6],
        'forearm.L': [-12, 0, 0],
        'upperArm.R': [-8, 0, -4],
        'forearm.R': [-20, 0, 0],
        'thigh.L': [-12, -6, 6],
        'shin.L': [20, 0, 0],
        'foot.L': [-6, 0, 0],
        'thigh.R': [0, 0, 5],
        'foot.R': [0, 0, -5],
      },
    },
  },
  {
    id: 'walk',
    label: 'Walk',
    pose: {
      pelvisOffset: [0, -0.021, 0],
      joints: {
        pelvis: [0, 6, 0],
        spine: [4, -8, 0],
        head: [-2, 2, 0],
        'thigh.L': [-28, 0, 0],
        'shin.L': [12, 0, 0],
        'foot.L': [-12, 0, 0],
        'thigh.R': [18, 0, 0],
        'shin.R': [30, 0, 0],
        'foot.R': [18, 0, 0],
        'upperArm.L': [22, 0, 6],
        'forearm.L': [-12, 0, 0],
        'upperArm.R': [-26, 0, -6],
        'forearm.R': [-30, 0, 0],
      },
    },
  },
  {
    id: 'run',
    label: 'Run',
    pose: {
      pelvisOffset: [0, -0.21, 0],
      joints: {
        pelvis: [8, 10, 0],
        spine: [14, -14, 0],
        head: [-14, 4, 0],
        'thigh.L': [-70, 0, 0],
        'shin.L': [70, 0, 0],
        'foot.L': [-10, 0, 0],
        'thigh.R': [25, 0, 0],
        'shin.R': [95, 0, 0],
        'foot.R': [30, 0, 0],
        'upperArm.L': [45, 0, 10],
        'forearm.L': [-90, 0, 0],
        'upperArm.R': [-55, 0, -10],
        'forearm.R': [-95, 0, 0],
        'fingers.L': [0, 0, -60],
        'fingers.R': [0, 0, 60],
      },
    },
  },
  {
    id: 'sit',
    label: 'Sit',
    pose: {
      pelvisOffset: [0, -0.43, 0],
      joints: {
        spine: [6, 0, 0],
        'thigh.L': [-90, 0, 4],
        'shin.L': [90, 0, 0],
        'thigh.R': [-90, 0, -4],
        'shin.R': [90, 0, 0],
        'upperArm.L': [-22, 0, 6],
        'forearm.L': [-60, 0, 0],
        'upperArm.R': [-22, 0, -6],
        'forearm.R': [-60, 0, 0],
      },
    },
  },
  {
    id: 'kneel',
    label: 'Kneel',
    pose: {
      pelvisOffset: [0, -0.4, 0],
      joints: {
        spine: [4, 0, 0],
        'thigh.L': [-88, 0, 4],
        'shin.L': [88, 0, 0],
        'thigh.R': [0, 0, -4],
        'shin.R': [110, 0, 0],
        'foot.R': [-20, 0, 0],
        'upperArm.L': [-30, 0, 8],
        'forearm.L': [-70, 0, 0],
        'upperArm.R': [-6, 0, -6],
        'forearm.R': [-10, 0, 0],
      },
    },
  },
  {
    id: 'crouch',
    label: 'Crouch',
    pose: {
      pelvisOffset: [0, -0.555, -0.1],
      joints: {
        pelvis: [20, 0, 0],
        spine: [25, 0, 0],
        neck: [-15, 0, 0],
        head: [-15, 0, 0],
        'thigh.L': [-118, 0, 10],
        'shin.L': [140, 0, 0],
        'foot.L': [-30, 0, 0],
        'thigh.R': [-118, 0, -10],
        'shin.R': [140, 0, 0],
        'foot.R': [-30, 0, 0],
        'upperArm.L': [-50, 0, 10],
        'forearm.L': [-60, 0, 0],
        'upperArm.R': [-50, 0, -10],
        'forearm.R': [-60, 0, 0],
      },
    },
  },
  {
    id: 'reach',
    label: 'Reach up',
    pose: {
      pelvisOffset: [0, 0.075, 0],
      joints: {
        spine: [-6, 0, -6],
        head: [-20, 0, 0],
        'clavicle.R': [0, 0, -25],
        'upperArm.R': [0, 0, -165],
        'forearm.R': [-10, 0, 0],
        'upperArm.L': [-10, 0, 10],
        'forearm.L': [-20, 0, 0],
        'foot.R': [25, 0, 0],
        'foot.L': [25, 0, 0],
      },
    },
  },
];

/** Hand shapes: only the listed joints change, the rest of the pose is kept. */
export const HAND_PRESETS: Array<{ id: string; label: string; joints: Record<string, [number, number, number]> }> = [
  {
    id: 'open',
    label: 'Open',
    joints: { 'fingers.L': [0, 0, 0], 'thumb.L': [0, 0, 0], 'fingers.R': [0, 0, 0], 'thumb.R': [0, 0, 0] },
  },
  {
    id: 'relaxed',
    label: 'Relaxed',
    joints: { 'fingers.L': [0, 0, -30], 'thumb.L': [-15, 0, -15], 'fingers.R': [0, 0, 30], 'thumb.R': [-15, 0, 15] },
  },
  {
    id: 'grip',
    label: 'Grip',
    joints: { 'fingers.L': [0, 0, -60], 'thumb.L': [-30, 0, -25], 'fingers.R': [0, 0, 60], 'thumb.R': [-30, 0, 25] },
  },
  {
    id: 'fist',
    label: 'Fist',
    joints: { 'fingers.L': [0, 0, -100], 'thumb.L': [-20, 0, -45], 'fingers.R': [0, 0, 100], 'thumb.R': [-20, 0, 45] },
  },
];
