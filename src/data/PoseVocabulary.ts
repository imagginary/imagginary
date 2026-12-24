/**
 * Phase 6B — Pose Vocabulary
 *
 * 17-joint OpenPose skeleton. All coordinates normalised to [0, 1]
 * within the bounding box (0,0 = top-left, 1,1 = bottom-right).
 *
 * "left" is the left side of the picture when the character faces us. Seen from behind, the sides
 * swap and the face is null: that is how the pose models tell front from back.
 *
 * Joint order (index 0-16):
 *   0  nose
 *   1  left_eye    2  right_eye
 *   3  left_ear    4  right_ear
 *   5  left_shoulder   6  right_shoulder
 *   7  left_elbow      8  right_elbow
 *   9  left_wrist     10  right_wrist
 *  11  left_hip       12  right_hip
 *  13  left_knee      14  right_knee
 *  15  left_ankle     16  right_ankle
 */

export interface Joint {
  x: number; // 0-1
  y: number; // 0-1
}

/** A single pose keyframe — one set of joint positions. */
export interface PoseKeyframe {
  /** 17 joints in the order above. Use null for occluded / unknown joints. */
  joints: (Joint | null)[];
  /** Optional transition hint for the animator. */
  easing?: 'linear' | 'ease-in' | 'ease-out' | 'ease-in-out';
}

export type PoseCategory =
  | 'standing'
  | 'sitting'
  | 'action'
  | 'combat'
  | 'expressive'
  | 'ground'
  | 'cinematic'
  | 'duo';

export interface PoseTemplate {
  id: string;
  name: string;
  description: string;
  category: PoseCategory;
  /** Static reference keyframe — shown in the browser grid. */
  keyframe: PoseKeyframe;
  /** The second person, on the right, in poses with two people. */
  partner?: PoseKeyframe;
  /** Optional multi-keyframe animation sequence (for timeline preview). */
  sequence?: PoseKeyframe[];
  /** Tags for search. */
  tags: string[];
}

// ─── Helper: build a joint array quickly ────────────────────────────────────
function j(...coords: ([number, number] | null)[]): (Joint | null)[] {
  // Ensure exactly 17 entries
  const out: (Joint | null)[] = Array(17).fill(null);
  coords.forEach((c, i) => { out[i] = c && { x: c[0], y: c[1] }; });
  return out;
}

// ─── Pose Library ────────────────────────────────────────────────────────────

export const POSE_VOCABULARY: PoseTemplate[] = [
  // ── STANDING ──────────────────────────────────────────────────────────────
  {
    id: 'standing-neutral',
    name: 'Standing Neutral',
    category: 'standing',
    description: 'Upright, arms at sides.',
    tags: ['neutral', 'idle', 'default'],
    keyframe: { joints: j(
      [0.50, 0.08],  // nose
      [0.47, 0.06], [0.53, 0.06],  // eyes
      [0.44, 0.07], [0.56, 0.07],  // ears
      [0.42, 0.20], [0.58, 0.20],  // shoulders
      [0.40, 0.36], [0.60, 0.36],  // elbows
      [0.38, 0.51], [0.62, 0.51],  // wrists
      [0.44, 0.52], [0.56, 0.52],  // hips
      [0.44, 0.70], [0.56, 0.70],  // knees
      [0.44, 0.90], [0.56, 0.90],  // ankles
    )},
  },
  {
    id: 'standing-arms-crossed',
    name: 'Arms Crossed',
    category: 'standing',
    description: 'Defensive or confident — arms folded across chest, looking straight ahead.',
    tags: ['defensive', 'confident', 'standoff'],
    keyframe: { joints: j(
      [0.50, 0.08],  // nose
      [0.47, 0.06], [0.53, 0.06],  // eyes
      [0.44, 0.07], [0.56, 0.07],  // ears
      [0.42, 0.20], [0.58, 0.20],  // shoulders
      [0.36, 0.34], [0.64, 0.34],  // elbows
      [0.55, 0.32], [0.45, 0.35],  // wrists
      [0.44, 0.52], [0.56, 0.52],  // hips
      [0.44, 0.70], [0.56, 0.70],  // knees
      [0.44, 0.90], [0.56, 0.90],  // ankles
    )},
  },
  {
    id: 'standing-hands-on-hips',
    name: 'Hands on Hips',
    category: 'standing',
    description: 'Power pose — hands resting on hips.',
    tags: ['power', 'confident', 'heroic'],
    keyframe: { joints: j(
      [0.50, 0.08],
      [0.47, 0.06], [0.53, 0.06],
      [0.44, 0.07], [0.56, 0.07],
      [0.42, 0.20], [0.58, 0.20],
      [0.35, 0.38], [0.65, 0.38],
      [0.40, 0.52], [0.60, 0.52],
      [0.44, 0.52], [0.56, 0.52],
      [0.44, 0.70], [0.56, 0.70],
      [0.44, 0.90], [0.56, 0.90],
    )},
  },
  {
    id: 'standing-one-arm-raised',
    name: 'One Arm Raised',
    category: 'standing',
    description: 'Reaching up or pointing.',
    tags: ['reach', 'point', 'gesture'],
    keyframe: { joints: j(
      [0.50, 0.18],
      [0.47, 0.17], [0.53, 0.17],
      [0.45, 0.18], [0.55, 0.18],
      [0.43, 0.29], [0.57, 0.29],
      [0.41, 0.43], [0.61, 0.18],
      [0.39, 0.56], [0.62, 0.13],
      [0.45, 0.57], [0.55, 0.57],
      [0.45, 0.73], [0.55, 0.73],
      [0.45, 0.91], [0.55, 0.91],
    )},
  },
  {
    id: 'standing-arms-spread',
    name: 'Arms Spread Wide',
    category: 'standing',
    description: 'Welcoming or dramatic open-arm gesture.',
    tags: ['welcoming', 'dramatic', 'open'],
    keyframe: { joints: j(
      [0.50, 0.08],
      [0.47, 0.06], [0.53, 0.06],
      [0.44, 0.07], [0.56, 0.07],
      [0.42, 0.20], [0.58, 0.20],
      [0.25, 0.25], [0.75, 0.25],
      [0.10, 0.30], [0.90, 0.30],
      [0.44, 0.52], [0.56, 0.52],
      [0.44, 0.70], [0.56, 0.70],
      [0.44, 0.90], [0.56, 0.90],
    )},
  },
  {
    id: 'standing-back-to-camera',
    name: 'Back to Camera',
    category: 'standing',
    description: 'Character faces away — mysterious or brooding.',
    tags: ['mysterious', 'brooding', 'rear'],
    keyframe: { joints: j(
      null,  // nose
      null, null,  // eyes
      [0.56, 0.075], [0.44, 0.075],  // ears
      [0.58, 0.20], [0.42, 0.20],  // shoulders
      [0.60, 0.35], [0.40, 0.35],  // elbows
      [0.61, 0.50], [0.39, 0.50],  // wrists
      [0.56, 0.52], [0.44, 0.52],  // hips
      [0.56, 0.70], [0.44, 0.70],  // knees
      [0.56, 0.90], [0.44, 0.90],  // ankles
    )},
  },
  {
    id: 'standing-contrapposto',
    name: 'Contrapposto',
    category: 'standing',
    description: 'Classical weight-shift stance — elegant.',
    tags: ['elegant', 'classical', 'weight shift'],
    keyframe: { joints: j(
      [0.51, 0.08],
      [0.48, 0.06], [0.54, 0.06],
      [0.45, 0.07], [0.57, 0.07],
      [0.41, 0.21], [0.59, 0.20],
      [0.38, 0.37], [0.61, 0.36],
      [0.36, 0.52], [0.63, 0.51],
      [0.43, 0.53], [0.57, 0.52],
      [0.42, 0.71], [0.57, 0.70],
      [0.42, 0.91], [0.58, 0.89],
    )},
  },
  {
    id: 'standing-prayer',
    name: 'Praying Hands',
    category: 'standing',
    description: 'Hands clasped at chest in prayer or supplication.',
    tags: ['prayer', 'supplication', 'reverence'],
    keyframe: { joints: j(
      [0.50, 0.08],
      [0.47, 0.06], [0.53, 0.06],
      [0.44, 0.07], [0.56, 0.07],
      [0.42, 0.20], [0.58, 0.20],
      [0.37, 0.34], [0.63, 0.34],
      [0.49, 0.25], [0.51, 0.25],
      [0.44, 0.52], [0.56, 0.52],
      [0.44, 0.70], [0.56, 0.70],
      [0.44, 0.90], [0.56, 0.90],
    )},
  },

  // ── SITTING ──────────────────────────────────────────────────────────────
  {
    id: 'sitting-upright',
    name: 'Sitting Upright',
    category: 'sitting',
    description: 'Seated with straight back.',
    tags: ['seated', 'upright', 'formal'],
    keyframe: { joints: j(
      [0.53, 0.14],  // nose
      [0.50, 0.12], [0.55, 0.12],  // eyes
      [0.44, 0.135], [0.565, 0.13],  // ears
      [0.38, 0.26], [0.54, 0.26],  // shoulders
      [0.37, 0.42], [0.57, 0.41],  // elbows
      [0.50, 0.54], [0.66, 0.53],  // wrists
      [0.41, 0.56], [0.51, 0.56],  // hips
      [0.61, 0.60], [0.71, 0.59],  // knees
      [0.60, 0.84], [0.70, 0.83],  // ankles
    )},
  },
  {
    id: 'sitting-leaning-forward',
    name: 'Leaning Forward',
    category: 'sitting',
    description: 'Seated, leaning in — engaged or conspiratorial.',
    tags: ['engaged', 'conspiratorial', 'intense'],
    keyframe: { joints: j(
      [0.63, 0.26],  // nose
      [0.605, 0.235], [0.65, 0.24],  // eyes
      [0.545, 0.23], [0.655, 0.235],  // ears
      [0.46, 0.33], [0.60, 0.34],  // shoulders
      [0.57, 0.51], [0.70, 0.50],  // elbows
      [0.70, 0.42], [0.75, 0.41],  // wrists
      [0.36, 0.58], [0.46, 0.58],  // hips
      [0.57, 0.60], [0.68, 0.59],  // knees
      [0.56, 0.84], [0.67, 0.83],  // ankles
    )},
  },
  {
    id: 'sitting-casual',
    name: 'Sitting Casual',
    category: 'sitting',
    description: 'Relaxed seated pose — one arm resting.',
    tags: ['casual', 'relaxed', 'informal'],
    keyframe: { joints: j(
      [0.46, 0.16],  // nose
      [0.43, 0.14], [0.48, 0.135],  // eyes
      [0.37, 0.15], [0.49, 0.145],  // ears
      [0.32, 0.28], [0.48, 0.27],  // shoulders
      [0.24, 0.42], [0.56, 0.42],  // elbows
      [0.30, 0.55], [0.66, 0.54],  // wrists
      [0.40, 0.58], [0.50, 0.58],  // hips
      [0.61, 0.58], [0.70, 0.61],  // knees
      [0.72, 0.80], [0.68, 0.85],  // ankles
    )},
  },
  {
    id: 'sitting-cross-legged',
    name: 'Cross-Legged',
    category: 'sitting',
    description: 'Floor-seated meditation or campfire pose.',
    tags: ['meditation', 'floor', 'calm'],
    keyframe: { joints: j(
      [0.50, 0.37],
      [0.47, 0.35], [0.53, 0.35],
      [0.44, 0.36], [0.56, 0.36],
      [0.42, 0.49], [0.58, 0.49],
      [0.37, 0.64], [0.63, 0.64],
      [0.31, 0.77], [0.69, 0.77],
      [0.44, 0.80], [0.56, 0.80],
      [0.26, 0.84], [0.74, 0.84],
      [0.54, 0.90], [0.46, 0.90],
    )},
  },

  // ── ACTION ─────────────────────────────────────────────────────────────────
  {
    id: 'action-running',
    name: 'Running',
    category: 'action',
    description: 'Mid-stride sprint — dynamic forward lean.',
    tags: ['running', 'sprint', 'chase'],
    keyframe: { joints: j(
      [0.52, 0.08],
      [0.50, 0.06], [0.55, 0.06],
      [0.47, 0.07], [0.58, 0.07],
      [0.44, 0.18], [0.60, 0.17],
      [0.36, 0.28], [0.65, 0.32],
      [0.31, 0.40], [0.68, 0.20],  // arms pumping
      [0.46, 0.48], [0.58, 0.47],
      [0.52, 0.64], [0.42, 0.66],  // knees out
      [0.56, 0.82], [0.38, 0.88],
    )},
  },
  {
    id: 'action-jumping',
    name: 'Jumping',
    category: 'action',
    description: 'Airborne leap — both feet off the ground.',
    tags: ['jump', 'leap', 'airborne'],
    keyframe: { joints: j(
      [0.50, 0.14],
      [0.47, 0.12], [0.53, 0.12],
      [0.44, 0.13], [0.56, 0.13],
      [0.42, 0.26], [0.58, 0.26],
      [0.31, 0.22], [0.69, 0.22],
      [0.25, 0.10], [0.75, 0.10],
      [0.44, 0.52], [0.56, 0.52],
      [0.36, 0.64], [0.65, 0.62],
      [0.33, 0.80], [0.70, 0.77],
    )},
  },
  {
    id: 'action-punching',
    name: 'Punching',
    category: 'action',
    description: 'Powerful right-hand punch fully extended.',
    tags: ['punch', 'fight', 'attack', 'power'],
    keyframe: { joints: j(
      [0.54, 0.10],
      [0.51, 0.08], [0.57, 0.08],
      [0.48, 0.09], [0.60, 0.09],
      [0.44, 0.22], [0.60, 0.20],
      [0.40, 0.36], [0.78, 0.22],  // right arm extended
      [0.37, 0.50], [0.93, 0.20],  // right wrist far forward
      [0.45, 0.52], [0.57, 0.51],
      [0.44, 0.70], [0.57, 0.70],
      [0.43, 0.90], [0.58, 0.90],
    )},
  },
  {
    id: 'action-kicking',
    name: 'Kicking',
    category: 'action',
    description: 'High kick — leg stretched out straight.',
    tags: ['kick', 'martial arts', 'fight'],
    keyframe: { joints: j(
      [0.36, 0.12],
      [0.34, 0.10], [0.39, 0.10],
      [0.30, 0.11], [0.41, 0.11],
      [0.29, 0.24], [0.43, 0.23],
      [0.24, 0.37], [0.50, 0.33],
      [0.21, 0.49], [0.42, 0.40],
      [0.38, 0.54], [0.47, 0.52],
      [0.38, 0.73], [0.68, 0.44],
      [0.38, 0.93], [0.89, 0.36],
    )},
  },
  {
    id: 'action-climbing',
    name: 'Climbing',
    category: 'action',
    description: 'Seen from behind, climbing a wall — hands on high grips, one knee raised.',
    tags: ['climb', 'reach', 'vertical'],
    keyframe: { joints: j(
      null,
      null, null,
      [0.56, 0.17], [0.44, 0.17],
      [0.58, 0.28], [0.42, 0.29],
      [0.69, 0.19], [0.31, 0.33],
      [0.67, 0.06], [0.27, 0.19],
      [0.56, 0.58], [0.44, 0.59],
      [0.60, 0.76], [0.29, 0.61],
      [0.57, 0.93], [0.31, 0.79],
    )},
  },
  {
    id: 'action-crouching',
    name: 'Crouching',
    category: 'action',
    description: 'Low stealth crouch — ready to spring.',
    tags: ['crouch', 'stealth', 'hide'],
    keyframe: { joints: j(
      [0.68, 0.33],  // nose
      [0.655, 0.305], [0.70, 0.31],  // eyes
      [0.60, 0.31], [0.705, 0.315],  // ears
      [0.50, 0.42], [0.63, 0.43],  // shoulders
      [0.50, 0.57], [0.70, 0.57],  // elbows
      [0.61, 0.67], [0.79, 0.67],  // wrists
      [0.36, 0.64], [0.46, 0.65],  // hips
      [0.56, 0.62], [0.66, 0.66],  // knees
      [0.44, 0.86], [0.56, 0.88],  // ankles
    )},
  },
  {
    id: 'action-diving',
    name: 'Diving / Lunging',
    category: 'action',
    description: 'Full-body forward dive or lunge.',
    tags: ['dive', 'lunge', 'forward', 'rescue'],
    keyframe: { joints: j(
      [0.55, 0.30],
      [0.52, 0.28], [0.58, 0.28],
      [0.49, 0.29], [0.61, 0.29],
      [0.48, 0.38], [0.65, 0.36],
      [0.38, 0.30], [0.76, 0.40],
      [0.26, 0.22], [0.88, 0.48],
      [0.50, 0.56], [0.62, 0.54],
      [0.44, 0.72], [0.70, 0.64],
      [0.38, 0.86], [0.78, 0.76],
    )},
  },

  // ── COMBAT ─────────────────────────────────────────────────────────────────
  {
    id: 'combat-guard',
    name: 'Guard Stance',
    category: 'combat',
    description: 'Boxing guard — fists raised, weight forward.',
    tags: ['boxing', 'guard', 'defense'],
    keyframe: { joints: j(
      [0.51, 0.10],
      [0.48, 0.08], [0.54, 0.08],
      [0.45, 0.09], [0.57, 0.09],
      [0.43, 0.22], [0.59, 0.21],
      [0.40, 0.29], [0.62, 0.30],
      [0.42, 0.18], [0.60, 0.20],  // fists up
      [0.45, 0.54], [0.57, 0.53],
      [0.44, 0.71], [0.57, 0.71],
      [0.43, 0.91], [0.58, 0.91],
    )},
  },
  {
    id: 'combat-sword-raised',
    name: 'Sword Raised',
    category: 'combat',
    description: 'Two-handed weapon raised overhead — dramatic strike pose.',
    tags: ['sword', 'weapon', 'overhead strike'],
    keyframe: { joints: j(
      [0.50, 0.20],
      [0.47, 0.18], [0.53, 0.18],
      [0.44, 0.19], [0.56, 0.19],
      [0.42, 0.31], [0.58, 0.31],
      [0.37, 0.17], [0.63, 0.17],
      [0.48, 0.07], [0.53, 0.06],
      [0.44, 0.60], [0.56, 0.60],
      [0.40, 0.77], [0.60, 0.77],
      [0.36, 0.94], [0.64, 0.94],
    )},
  },
  {
    id: 'combat-gun-aim',
    name: 'Gun Aim (Two-Handed)',
    category: 'combat',
    description: 'Isosceles pistol stance — both arms extended forward.',
    tags: ['gun', 'aim', 'pistol', 'tactical'],
    keyframe: { joints: j(
      [0.52, 0.10],
      [0.49, 0.08], [0.55, 0.08],
      [0.46, 0.09], [0.58, 0.09],
      [0.44, 0.22], [0.60, 0.21],
      [0.52, 0.28], [0.68, 0.26],
      [0.64, 0.26], [0.80, 0.24],  // both arms forward
      [0.45, 0.54], [0.57, 0.53],
      [0.44, 0.72], [0.57, 0.72],
      [0.43, 0.92], [0.58, 0.92],
    )},
  },
  {
    id: 'combat-sniper-prone',
    name: 'Sniper Prone',
    category: 'combat',
    description: 'Lying flat — elbows on ground, weapon trained forward.',
    tags: ['sniper', 'prone', 'lying', 'stealth'],
    keyframe: { joints: j(
      [0.10, 0.51],  // nose
      [0.115, 0.485], [0.13, 0.485],  // eyes
      [0.17, 0.485], [0.18, 0.49],  // ears
      [0.22, 0.56], [0.26, 0.57],  // shoulders
      [0.15, 0.68], [0.20, 0.69],  // elbows
      [0.04, 0.60], [0.08, 0.61],  // wrists
      [0.50, 0.65], [0.51, 0.67],  // hips
      [0.72, 0.67], [0.73, 0.69],  // knees
      [0.94, 0.68], [0.95, 0.70],  // ankles
    )},
  },

  // ── EXPRESSIVE ─────────────────────────────────────────────────────────────
  {
    id: 'expressive-despair',
    name: 'Despair / Grief',
    category: 'expressive',
    description: 'Head bowed, shoulders slumped — raw emotion.',
    tags: ['grief', 'despair', 'sad', 'emotional'],
    keyframe: { joints: j(
      [0.50, 0.19],  // nose
      [0.47, 0.165], [0.53, 0.165],  // eyes
      [0.44, 0.135], [0.56, 0.135],  // ears
      [0.42, 0.25], [0.58, 0.25],  // shoulders
      [0.38, 0.40], [0.62, 0.40],  // elbows
      [0.42, 0.54], [0.58, 0.54],  // wrists
      [0.44, 0.54], [0.56, 0.54],  // hips
      [0.44, 0.72], [0.56, 0.72],  // knees
      [0.44, 0.91], [0.56, 0.91],  // ankles
    )},
  },
  {
    id: 'expressive-triumph',
    name: 'Triumph',
    category: 'expressive',
    description: 'Both fists raised in victory.',
    tags: ['victory', 'triumph', 'cheer', 'hero'],
    keyframe: { joints: j(
      [0.50, 0.18],
      [0.47, 0.17], [0.53, 0.17],
      [0.45, 0.18], [0.55, 0.18],
      [0.43, 0.29], [0.57, 0.29],
      [0.34, 0.20], [0.66, 0.20],
      [0.31, 0.13], [0.69, 0.13],
      [0.45, 0.57], [0.55, 0.57],
      [0.44, 0.73], [0.56, 0.73],
      [0.44, 0.91], [0.56, 0.91],
    )},
  },
  {
    id: 'expressive-pointing',
    name: 'Pointing / Accusing',
    category: 'expressive',
    description: 'Dramatic accusatory point — one arm fully extended.',
    tags: ['pointing', 'accuse', 'dramatic', 'gesture'],
    keyframe: { joints: j(
      [0.50, 0.08],
      [0.47, 0.06], [0.53, 0.06],
      [0.44, 0.07], [0.56, 0.07],
      [0.42, 0.20], [0.58, 0.20],
      [0.38, 0.34], [0.70, 0.24],
      [0.36, 0.48], [0.84, 0.20],  // right arm fully extended
      [0.44, 0.52], [0.56, 0.52],
      [0.44, 0.70], [0.56, 0.70],
      [0.44, 0.90], [0.56, 0.90],
    )},
  },
  {
    id: 'expressive-shrug',
    name: 'Shrug',
    category: 'expressive',
    description: 'Shoulders raised, palms up — uncertainty or indifference.',
    tags: ['shrug', 'uncertain', 'confused', 'comedy'],
    keyframe: { joints: j(
      [0.50, 0.08],
      [0.47, 0.06], [0.53, 0.06],
      [0.44, 0.07], [0.56, 0.07],
      [0.41, 0.17], [0.59, 0.17],  // shoulders raised
      [0.34, 0.28], [0.66, 0.28],  // elbows out
      [0.30, 0.22], [0.70, 0.22],  // palms up
      [0.44, 0.52], [0.56, 0.52],
      [0.44, 0.70], [0.56, 0.70],
      [0.44, 0.90], [0.56, 0.90],
    )},
  },
  {
    id: 'expressive-surrender',
    name: 'Surrender',
    category: 'expressive',
    description: 'Hands raised — surrender or disbelief.',
    tags: ['surrender', 'hands up', 'disbelief'],
    keyframe: { joints: j(
      [0.50, 0.18],
      [0.47, 0.17], [0.53, 0.17],
      [0.45, 0.18], [0.55, 0.18],
      [0.43, 0.29], [0.57, 0.29],
      [0.38, 0.22], [0.62, 0.22],
      [0.36, 0.15], [0.64, 0.15],
      [0.45, 0.57], [0.55, 0.57],
      [0.45, 0.73], [0.55, 0.73],
      [0.45, 0.91], [0.55, 0.91],
    )},
  },
  {
    id: 'expressive-thinking',
    name: 'Thinking / Pondering',
    category: 'expressive',
    description: 'Hand touching the chin, fingers on the lips — contemplative.',
    tags: ['think', 'ponder', 'contemplate', 'smart'],
    keyframe: { joints: j(
      [0.50, 0.08],
      [0.47, 0.06], [0.53, 0.06],
      [0.44, 0.07], [0.56, 0.07],
      [0.42, 0.20], [0.58, 0.20],
      [0.38, 0.34], [0.58, 0.30],
      [0.36, 0.48], [0.50, 0.12],
      [0.44, 0.52], [0.56, 0.52],
      [0.44, 0.70], [0.56, 0.70],
      [0.44, 0.90], [0.56, 0.90],
    )},
  },
  {
    id: 'expressive-facepalm',
    name: 'Facepalm',
    category: 'expressive',
    description: 'Hand covering face — exasperation or embarrassment.',
    tags: ['facepalm', 'embarrassed', 'exasperated', 'comedy'],
    keyframe: { joints: j(
      [0.50, 0.08],
      [0.47, 0.06], [0.53, 0.06],
      [0.44, 0.07], [0.56, 0.07],
      [0.42, 0.20], [0.58, 0.20],
      [0.38, 0.34], [0.58, 0.30],
      [0.36, 0.48], [0.50, 0.10],  // right palm over face
      [0.44, 0.52], [0.56, 0.52],
      [0.44, 0.70], [0.56, 0.70],
      [0.44, 0.90], [0.56, 0.90],
    )},
  },

  // ── GROUND ────────────────────────────────────────────────────────────────
  {
    id: 'ground-fallen',
    name: 'Fallen',
    category: 'ground',
    description: 'Collapsed on the ground — defeated or unconscious.',
    tags: ['fallen', 'collapse', 'defeated', 'dead'],
    keyframe: { joints: j(
      [0.10, 0.70],  // nose
      [0.095, 0.68], [0.12, 0.675],  // eyes
      [0.13, 0.70], [0.155, 0.695],  // ears
      [0.22, 0.69], [0.23, 0.76],  // shoulders
      [0.30, 0.61], [0.35, 0.82],  // elbows
      [0.42, 0.58], [0.47, 0.85],  // wrists
      [0.50, 0.72], [0.50, 0.77],  // hips
      [0.70, 0.65], [0.72, 0.79],  // knees
      [0.88, 0.76], [0.94, 0.81],  // ankles
    )},
  },
  {
    id: 'ground-kneeling',
    name: 'Kneeling',
    category: 'ground',
    description: 'One knee down — proposal, reverence, or exhaustion.',
    tags: ['kneel', 'proposal', 'reverence', 'exhausted'],
    keyframe: { joints: j(
      [0.54, 0.20],  // nose
      [0.515, 0.18], [0.56, 0.18],  // eyes
      [0.46, 0.19], [0.57, 0.19],  // ears
      [0.40, 0.32], [0.55, 0.32],  // shoulders
      [0.38, 0.47], [0.61, 0.46],  // elbows
      [0.47, 0.58], [0.68, 0.59],  // wrists
      [0.42, 0.61], [0.51, 0.61],  // hips
      [0.46, 0.85], [0.70, 0.63],  // knees
      [0.24, 0.89], [0.69, 0.87],  // ankles
    )},
  },
  {
    id: 'ground-push-up',
    name: 'Push-Up Position',
    category: 'ground',
    description: 'Plank / push-up — horizontal body, arms supporting.',
    tags: ['push-up', 'plank', 'exercise', 'training'],
    keyframe: { joints: j(
      [0.10, 0.50],  // nose
      [0.115, 0.475], [0.13, 0.475],  // eyes
      [0.17, 0.47], [0.18, 0.475],  // ears
      [0.24, 0.54], [0.27, 0.55],  // shoulders
      [0.24, 0.65], [0.28, 0.66],  // elbows
      [0.23, 0.76], [0.28, 0.77],  // wrists
      [0.55, 0.62], [0.56, 0.64],  // hips
      [0.74, 0.68], [0.75, 0.70],  // knees
      [0.93, 0.74], [0.94, 0.76],  // ankles
    )},
  },
  {
    id: 'ground-crawling',
    name: 'Crawling',
    category: 'ground',
    description: 'On hands and knees — stealth, injury, or dramatic moment.',
    tags: ['crawl', 'stealth', 'injured', 'ground'],
    keyframe: { joints: j(
      [0.10, 0.50],  // nose
      [0.115, 0.475], [0.13, 0.475],  // eyes
      [0.17, 0.47], [0.18, 0.475],  // ears
      [0.26, 0.52], [0.29, 0.53],  // shoulders
      [0.24, 0.65], [0.31, 0.66],  // elbows
      [0.21, 0.79], [0.31, 0.80],  // wrists
      [0.60, 0.52], [0.62, 0.54],  // hips
      [0.58, 0.77], [0.68, 0.79],  // knees
      [0.82, 0.80], [0.92, 0.81],  // ankles
    )},
  },

  // ── CINEMATIC ────────────────────────────────────────────────────────────
  {
    id: 'cinematic-silhouette',
    name: 'Silhouette Stance',
    category: 'cinematic',
    description: 'Arms slightly out, feet apart — classic hero silhouette.',
    tags: ['silhouette', 'hero', 'iconic', 'cinematic'],
    keyframe: { joints: j(
      [0.50, 0.07],
      [0.47, 0.05], [0.53, 0.05],
      [0.44, 0.06], [0.56, 0.06],
      [0.40, 0.19], [0.60, 0.19],
      [0.32, 0.32], [0.68, 0.32],
      [0.28, 0.46], [0.72, 0.46],
      [0.43, 0.52], [0.57, 0.52],
      [0.40, 0.70], [0.60, 0.70],
      [0.38, 0.92], [0.62, 0.92],
    )},
  },
  {
    id: 'cinematic-over-shoulder',
    name: 'Over Shoulder Turn',
    category: 'cinematic',
    description: 'Three-quarter turn, looking back — goodbye or warning.',
    tags: ['over shoulder', 'turn', 'cinematic', 'departure'],
    keyframe: { joints: j(
      [0.40, 0.095],  // nose
      null, [0.425, 0.075],  // eyes
      null, [0.49, 0.08],  // ears
      [0.57, 0.21], [0.43, 0.20],  // shoulders
      [0.61, 0.36], [0.40, 0.35],  // elbows
      [0.62, 0.51], [0.40, 0.50],  // wrists
      [0.56, 0.52], [0.45, 0.52],  // hips
      [0.56, 0.71], [0.46, 0.71],  // knees
      [0.56, 0.91], [0.47, 0.91],  // ankles
    )},
  },
  {
    id: 'cinematic-dramatic-fall',
    name: 'Dramatic Fall',
    category: 'cinematic',
    description: 'Mid-fall — falling backward, arms flung out.',
    tags: ['fall', 'dramatic', 'death', 'collapse'],
    keyframe: { joints: j(
      [0.27, 0.27],
      [0.25, 0.29], [0.27, 0.30],
      [0.24, 0.35], [0.28, 0.36],
      [0.33, 0.42], [0.37, 0.44],
      [0.38, 0.27], [0.45, 0.30],
      [0.43, 0.13], [0.55, 0.18],
      [0.55, 0.60], [0.57, 0.62],
      [0.74, 0.54], [0.72, 0.66],
      [0.88, 0.65], [0.82, 0.81],
    )},
  },
  {
    id: 'cinematic-hands-clasped-down',
    name: 'Reverent Bow',
    category: 'cinematic',
    description: 'Deep forward bow — respect, defeat, or ceremony.',
    tags: ['bow', 'reverence', 'ceremony', 'defeat'],
    keyframe: { joints: j(
      [0.80, 0.49],  // nose
      [0.805, 0.46], [0.82, 0.465],  // eyes
      [0.765, 0.43], [0.78, 0.435],  // ears
      [0.66, 0.37], [0.70, 0.40],  // shoulders
      [0.60, 0.50], [0.65, 0.53],  // elbows
      [0.54, 0.60], [0.60, 0.63],  // wrists
      [0.36, 0.50], [0.42, 0.51],  // hips
      [0.36, 0.71], [0.42, 0.72],  // knees
      [0.35, 0.92], [0.42, 0.93],  // ankles
    )},
  },
  {
    id: 'cinematic-back-wall',
    name: 'Against the Wall',
    category: 'cinematic',
    description: 'Leaning flat against a brick wall, palms on the wall, facing the camera — tense or hiding.',
    tags: ['wall', 'tense', 'hiding', 'suspense'],
    keyframe: { joints: j(
      [0.52, 0.08],
      [0.50, 0.06], [0.55, 0.06],
      [0.45, 0.07], [0.57, 0.07],
      [0.42, 0.20], [0.58, 0.20],
      [0.33, 0.32], [0.67, 0.32],
      [0.26, 0.44], [0.74, 0.44],
      [0.44, 0.53], [0.56, 0.53],
      [0.43, 0.72], [0.62, 0.69],
      [0.43, 0.92], [0.57, 0.90],
    )},
  },
  {
    id: 'cinematic-embrace',
    name: 'Embrace (Lead)',
    category: 'cinematic',
    description: 'Arms wrapping around — the giving side of a hug.',
    tags: ['hug', 'embrace', 'comfort', 'love'],
    keyframe: { joints: j(
      [0.50, 0.08],
      [0.47, 0.06], [0.53, 0.06],
      [0.44, 0.07], [0.56, 0.07],
      [0.40, 0.20], [0.58, 0.20],
      [0.46, 0.32], [0.62, 0.28],
      [0.52, 0.42], [0.56, 0.24],  // arms wrapping forward
      [0.44, 0.52], [0.56, 0.52],
      [0.44, 0.70], [0.56, 0.70],
      [0.44, 0.90], [0.56, 0.90],
    )},
  },
  {
    id: 'cinematic-reaching-out',
    name: 'Reaching Out',
    category: 'cinematic',
    description: 'Desperate reach forward — separation or rescue.',
    tags: ['reach', 'desperate', 'rescue', 'separation'],
    keyframe: { joints: j(
      [0.54, 0.10],
      [0.51, 0.08], [0.57, 0.08],
      [0.48, 0.09], [0.60, 0.09],
      [0.44, 0.22], [0.62, 0.20],
      [0.40, 0.32], [0.74, 0.22],
      [0.36, 0.42], [0.86, 0.18],  // right arm fully reaching
      [0.46, 0.54], [0.58, 0.52],
      [0.44, 0.72], [0.58, 0.72],
      [0.43, 0.92], [0.58, 0.92],
    )},
  },
  {
    id: 'cinematic-monologue',
    name: 'Monologue Stance',
    category: 'cinematic',
    description: 'One hand on chest, one extended — passionate speech.',
    tags: ['speech', 'monologue', 'passion', 'drama'],
    keyframe: { joints: j(
      [0.50, 0.08],
      [0.47, 0.06], [0.53, 0.06],
      [0.44, 0.07], [0.56, 0.07],
      [0.42, 0.20], [0.58, 0.20],
      [0.44, 0.32], [0.66, 0.24],
      [0.46, 0.24], [0.78, 0.18],  // right arm extended outward
      [0.44, 0.52], [0.56, 0.52],
      [0.44, 0.70], [0.56, 0.70],
      [0.44, 0.90], [0.56, 0.90],
    )},
  },
  {
    id: 'cinematic-look-up',
    name: 'Looking Up',
    category: 'cinematic',
    description: 'Seen from the side, head tilted back, face to the sky — awe, hope, or rain shot.',
    tags: ['look up', 'sky', 'awe', 'hope'],
    keyframe: { joints: j(
      [0.55, 0.05],
      [0.51, 0.04], null,
      [0.45, 0.10], null,
      [0.44, 0.20], [0.53, 0.21],
      [0.41, 0.36], [0.54, 0.37],
      [0.42, 0.51], [0.57, 0.51],
      [0.45, 0.52], [0.53, 0.52],
      [0.45, 0.71], [0.53, 0.71],
      [0.44, 0.90], [0.54, 0.90],
    )},
  },
  {
    id: 'cinematic-lean-doorway',
    name: 'Leaning in Doorway',
    category: 'cinematic',
    description: 'Leaning in an open doorway, one hand high on the door frame — cool, relaxed authority.',
    tags: ['doorway', 'lean', 'cool', 'authority'],
    keyframe: { joints: j(
      [0.50, 0.19],
      [0.47, 0.18], [0.53, 0.18],
      [0.45, 0.18], [0.55, 0.18],
      [0.44, 0.30], [0.59, 0.29],
      [0.41, 0.42], [0.66, 0.22],
      [0.39, 0.55], [0.69, 0.15],
      [0.45, 0.59], [0.57, 0.59],
      [0.45, 0.75], [0.57, 0.75],
      [0.45, 0.92], [0.58, 0.92],
    )},
  },

  // ── TWO PEOPLE ────────────────────────────────────────────────────────────
  // The left person first, then the right one. {a} is the first person, {b} the second.
  {
    id: 'duo-handshake',
    name: 'Handshake',
    category: 'duo',
    description: 'The two people stand face to face and shake hands.',
    tags: ['two people', 'handshake', 'meet', 'deal', 'greeting'],
    keyframe: { joints: j(
      [0.362, 0.14],
      [0.352, 0.122], null,
      [0.313, 0.132], null,
      [0.319, 0.25], [0.351, 0.25],
      [0.388, 0.37], [0.343, 0.39],
      [0.486, 0.39], [0.328, 0.51],
      [0.316, 0.53], [0.34, 0.53],
      [0.313, 0.72], [0.358, 0.72],
      [0.298, 0.92], [0.358, 0.92],
    )},
    partner: { joints: j(
      [0.64, 0.13],
      null, [0.649, 0.112],
      null, [0.688, 0.122],
      [0.651, 0.24], [0.682, 0.24],
      [0.613, 0.36], [0.681, 0.39],
      [0.516, 0.39], [0.688, 0.51],
      [0.662, 0.53], [0.686, 0.53],
      [0.643, 0.72], [0.688, 0.72],
      [0.643, 0.92], [0.703, 0.92],
    )},
  },
  {
    id: 'duo-hug',
    name: 'Hug',
    category: 'duo',
    description: 'The two people hug each other tightly.',
    tags: ['two people', 'hug', 'embrace', 'love', 'reunion', 'comfort'],
    keyframe: { joints: j(
      [0.489, 0.14],
      [0.48, 0.122], null,
      [0.441, 0.132], null,
      [0.439, 0.25], [0.471, 0.25],
      [0.516, 0.35], [0.508, 0.30],
      [0.598, 0.31], [0.583, 0.26],
      [0.432, 0.53], [0.456, 0.53],
      [0.433, 0.72], [0.463, 0.72],
      [0.426, 0.92], [0.463, 0.92],
    )},
    partner: { joints: j(
      [0.519, 0.16],
      null, [0.529, 0.142],
      null, [0.568, 0.152],
      [0.538, 0.26], [0.57, 0.26],
      [0.508, 0.33], [0.501, 0.39],
      [0.433, 0.30], [0.418, 0.38],
      [0.553, 0.54], [0.577, 0.54],
      [0.546, 0.73], [0.576, 0.73],
      [0.546, 0.92], [0.583, 0.92],
    )},
  },
  {
    id: 'duo-walk',
    name: 'Walking Together',
    category: 'duo',
    description: 'The two people walk side by side towards the camera, a step apart, arms swinging at their own sides.',
    tags: ['two people', 'walk', 'side by side', 'friends', 'partners'],
    keyframe: { joints: j(
      [0.358, 0.14],
      [0.342, 0.122], [0.375, 0.122],
      [0.324, 0.13], [0.392, 0.13],
      [0.302, 0.25], [0.414, 0.25],
      [0.279, 0.38], [0.433, 0.38],
      [0.291, 0.50], [0.414, 0.48],
      [0.324, 0.53], [0.392, 0.53],
      [0.324, 0.73], [0.396, 0.71],
      [0.324, 0.93], [0.392, 0.86],
    )},
    partner: { joints: j(
      [0.643, 0.14],
      [0.627, 0.122], [0.66, 0.122],
      [0.61, 0.13], [0.677, 0.13],
      [0.587, 0.25], [0.70, 0.25],
      [0.565, 0.38], [0.718, 0.38],
      [0.576, 0.50], [0.70, 0.48],
      [0.61, 0.53], [0.677, 0.53],
      [0.61, 0.73], [0.681, 0.71],
      [0.61, 0.93], [0.677, 0.86],
    )},
  },
  {
    id: 'duo-back-to-back',
    name: 'Back to Back',
    category: 'duo',
    description: 'The two people stand back to back with crossed arms, one looks left and one looks right.',
    tags: ['two people', 'back to back', 'rivals', 'team', 'poster'],
    keyframe: { joints: j(
      [0.402, 0.14],
      null, [0.412, 0.122],
      null, [0.451, 0.132],
      [0.424, 0.25], [0.456, 0.25],
      [0.402, 0.385], [0.428, 0.385],
      [0.379, 0.35], [0.361, 0.345],
      [0.435, 0.53], [0.46, 0.53],
      [0.409, 0.71], [0.443, 0.72],
      [0.379, 0.92], [0.435, 0.92],
    )},
    partner: { joints: j(
      [0.598, 0.14],
      [0.588, 0.122], null,
      [0.549, 0.132], null,
      [0.544, 0.25], [0.576, 0.25],
      [0.572, 0.385], [0.598, 0.385],
      [0.639, 0.345], [0.621, 0.35],
      [0.54, 0.53], [0.565, 0.53],
      [0.557, 0.72], [0.591, 0.71],
      [0.565, 0.92], [0.621, 0.92],
    )},
  },
  {
    id: 'duo-table',
    name: 'At a Table',
    category: 'duo',
    description: 'The two people sit across from each other at a small table, forearms on the table.',
    tags: ['two people', 'table', 'sit', 'talk', 'dinner', 'interrogation', 'meeting'],
    keyframe: { joints: j(
      [0.28, 0.30],
      [0.27, 0.282], null,
      [0.231, 0.292], null,
      [0.229, 0.41], [0.261, 0.41],
      [0.298, 0.53], [0.306, 0.51],
      [0.381, 0.52], [0.392, 0.49],
      [0.214, 0.68], [0.238, 0.68],
      [0.351, 0.69], [0.358, 0.68],
      [0.343, 0.90], [0.373, 0.89],
    )},
    partner: { joints: j(
      [0.72, 0.30],
      null, [0.73, 0.282],
      null, [0.769, 0.292],
      [0.739, 0.41], [0.771, 0.41],
      [0.694, 0.51], [0.702, 0.53],
      [0.608, 0.49], [0.619, 0.52],
      [0.762, 0.68], [0.786, 0.68],
      [0.642, 0.68], [0.649, 0.69],
      [0.627, 0.89], [0.657, 0.90],
    )},
  },
  {
    id: 'duo-dance',
    name: 'Dancing',
    category: 'duo',
    description: 'The two people dance close together, one hand on the waist, their other hands joined and raised.',
    tags: ['two people', 'dance', 'waltz', 'party', 'romance'],
    keyframe: { joints: j(
      [0.46, 0.14],
      [0.45, 0.122], null,
      [0.411, 0.132], null,
      [0.417, 0.25], [0.448, 0.25],
      [0.486, 0.38], [0.493, 0.20],
      [0.568, 0.43], [0.508, 0.09],
      [0.409, 0.53], [0.433, 0.53],
      [0.403, 0.72], [0.456, 0.72],
      [0.373, 0.92], [0.471, 0.92],
    )},
    partner: { joints: j(
      [0.542, 0.16],
      null, [0.552, 0.142],
      null, [0.591, 0.152],
      [0.561, 0.27], [0.592, 0.27],
      [0.546, 0.21], [0.523, 0.35],
      [0.512, 0.10], [0.456, 0.27],
      [0.576, 0.54], [0.60, 0.54],
      [0.568, 0.73], [0.613, 0.73],
      [0.553, 0.92], [0.651, 0.92],
    )},
  },
  {
    id: 'duo-punch',
    name: 'Punch',
    category: 'duo',
    description: '{a} punches {b} in the face. {b} staggers back.',
    tags: ['two people', 'punch', 'hit', 'fight', 'combat', 'brawl'],
    keyframe: { joints: j(
      [0.399, 0.17],
      [0.39, 0.152], null,
      [0.351, 0.162], null,
      [0.342, 0.28], [0.373, 0.28],
      [0.456, 0.27], [0.411, 0.40],
      [0.561, 0.235], [0.433, 0.29],
      [0.282, 0.55], [0.306, 0.55],
      [0.238, 0.73], [0.373, 0.71],
      [0.171, 0.92], [0.388, 0.92],
    )},
    partner: { joints: j(
      [0.61, 0.19],
      null, [0.619, 0.172],
      null, [0.658, 0.182],
      [0.643, 0.29], [0.675, 0.29],
      [0.598, 0.41], [0.748, 0.37],
      [0.546, 0.49], [0.816, 0.28],
      [0.643, 0.56], [0.667, 0.56],
      [0.621, 0.75], [0.733, 0.73],
      [0.606, 0.94], [0.801, 0.91],
    )},
  },
  {
    id: 'duo-argument',
    name: 'Argument',
    category: 'duo',
    description: '{a} leans in, shouts and points at {b}. {b} holds up both open palms, apart, to calm things down.',
    tags: ['two people', 'argue', 'shout', 'accuse', 'conflict', 'angry'],
    keyframe: { joints: j(
      [0.429, 0.15],
      [0.42, 0.132], null,
      [0.381, 0.142], null,
      [0.364, 0.26], [0.396, 0.26],
      [0.463, 0.31], [0.336, 0.39],
      [0.561, 0.29], [0.366, 0.50],
      [0.327, 0.54], [0.351, 0.54],
      [0.313, 0.73], [0.373, 0.72],
      [0.268, 0.92], [0.388, 0.92],
    )},
    partner: { joints: j(
      [0.662, 0.14],
      null, [0.672, 0.122],
      null, [0.711, 0.132],
      [0.681, 0.25], [0.712, 0.25],
      [0.651, 0.36], [0.673, 0.38],
      [0.606, 0.25], [0.621, 0.28],
      [0.681, 0.53], [0.705, 0.53],
      [0.673, 0.72], [0.711, 0.72],
      [0.666, 0.92], [0.733, 0.92],
    )},
  },
  {
    id: 'duo-gunpoint',
    name: 'At Gunpoint',
    category: 'duo',
    description: '{a} aims a pistol straight at {b} with both hands. {b} surrenders, hands up.',
    tags: ['two people', 'gun', 'threat', 'robbery', 'hands up', 'standoff'],
    keyframe: { joints: j(
      [0.309, 0.14],
      [0.30, 0.122], null,
      [0.261, 0.132], null,
      [0.259, 0.25], [0.291, 0.25],
      [0.358, 0.26], [0.366, 0.30],
      [0.456, 0.24], [0.452, 0.25],
      [0.252, 0.53], [0.276, 0.53],
      [0.238, 0.72], [0.298, 0.72],
      [0.201, 0.92], [0.313, 0.92],
    )},
    partner: { joints: j(
      [0.692, 0.18],
      null, [0.702, 0.162],
      null, [0.741, 0.172],
      [0.711, 0.29], [0.742, 0.29],
      [0.666, 0.22], [0.786, 0.20],
      [0.673, 0.09], [0.771, 0.08],
      [0.726, 0.56], [0.75, 0.56],
      [0.718, 0.74], [0.748, 0.74],
      [0.711, 0.93], [0.763, 0.93],
    )},
  },
  {
    id: 'duo-proposal',
    name: 'Proposal',
    category: 'duo',
    description: '{a} kneels on one knee and holds out a small open ring box to {b}. {b} covers their mouth in surprise.',
    tags: ['two people', 'propose', 'marriage', 'ring', 'kneel', 'romance'],
    keyframe: { joints: j(
      [0.37, 0.38],
      [0.36, 0.362], null,
      [0.321, 0.372], null,
      [0.319, 0.49], [0.351, 0.49],
      [0.388, 0.60], [0.388, 0.58],
      [0.478, 0.55], [0.486, 0.53],
      [0.297, 0.75], [0.321, 0.75],
      [0.298, 0.92], [0.418, 0.74],
      [0.186, 0.93], [0.418, 0.93],
    )},
    partner: { joints: j(
      [0.602, 0.14],
      null, [0.612, 0.122],
      null, [0.651, 0.132],
      [0.621, 0.25], [0.652, 0.25],
      [0.591, 0.38], [0.621, 0.39],
      [0.531, 0.48], [0.606, 0.23],
      [0.636, 0.53], [0.66, 0.53],
      [0.628, 0.72], [0.658, 0.72],
      [0.621, 0.92], [0.666, 0.92],
    )},
  },
  {
    id: 'duo-help-up',
    name: 'Helping Up',
    category: 'duo',
    description: '{a} bends down and pulls {b} up from the ground by the hand.',
    tags: ['two people', 'help', 'rescue', 'pull up', 'ground', 'support'],
    keyframe: { joints: j(
      [0.46, 0.28],
      [0.45, 0.262], null,
      [0.411, 0.272], null,
      [0.379, 0.36], [0.411, 0.36],
      [0.448, 0.47], [0.381, 0.49],
      [0.531, 0.56], [0.366, 0.61],
      [0.274, 0.55], [0.298, 0.55],
      [0.298, 0.74], [0.358, 0.73],
      [0.253, 0.93], [0.358, 0.93],
    )},
    partner: { joints: j(
      [0.647, 0.53],
      null, [0.657, 0.512],
      null, [0.696, 0.522],
      [0.673, 0.64], [0.705, 0.64],
      [0.763, 0.76], [0.621, 0.66],
      [0.808, 0.90], [0.546, 0.57],
      [0.718, 0.87], [0.742, 0.87],
      [0.583, 0.79], [0.606, 0.72],
      [0.508, 0.93], [0.568, 0.92],
    )},
  },
  {
    id: 'duo-support',
    name: 'Supporting a Wounded Friend',
    category: 'duo',
    description: '{b} is hurt, limps and has one arm over the shoulders of {a}, who holds them up. Both are on their feet.',
    tags: ['two people', 'wounded', 'injured', 'help', 'limp', 'rescue', 'war'],
    keyframe: { joints: j(
      [0.418, 0.14],
      [0.402, 0.122], [0.435, 0.122],
      [0.384, 0.13], [0.452, 0.13],
      [0.362, 0.25], [0.474, 0.25],
      [0.336, 0.37], [0.538, 0.37],
      [0.358, 0.28], [0.613, 0.45],
      [0.384, 0.53], [0.452, 0.53],
      [0.373, 0.73], [0.463, 0.71],
      [0.366, 0.93], [0.471, 0.88],
    )},
    partner: { joints: j(
      [0.546, 0.22],
      [0.529, 0.202], [0.562, 0.202],
      [0.512, 0.21], [0.58, 0.21],
      [0.512, 0.31], [0.613, 0.33],
      [0.448, 0.24], [0.651, 0.45],
      [0.369, 0.29], [0.583, 0.52],
      [0.538, 0.58], [0.602, 0.59],
      [0.531, 0.75], [0.621, 0.75],
      [0.523, 0.93], [0.658, 0.89],
    )},
  },
];

/** The people of a pose, from left to right. `swapped` mirrors the pose, so that the other person does it. */
export function poseFigures(template: PoseTemplate, swapped = false): PoseKeyframe[] {
  if (!template.partner) return [template.keyframe];
  if (!swapped) return [template.keyframe, template.partner];
  // In a mirror, left and right change places: joints 1 and 2, 3 and 4, and so on.
  const mirror = ({ joints }: PoseKeyframe): PoseKeyframe => ({
    joints: joints.map((_, i) => {
      const from = joints[i === 0 ? 0 : i % 2 ? i + 1 : i - 1];
      return from && { x: 1 - from.x, y: from.y };
    }),
  });
  return [mirror(template.partner), mirror(template.keyframe)];
}

/** What the pose shows, in words. In poses with two people it says who does what. */
export function describePose(template: PoseTemplate, swapped = false): string {
  const [a, b] = swapped ? ['right', 'left'] : ['left', 'right'];
  return template.description
    .replace(/\{a\}/g, `the person on the ${a}`)
    .replace(/\{b\}/g, `the person on the ${b}`)
    .replace(/(^|\. )the person/g, '$1The person');
}

/** Whether the two people do different things, so that they can swap roles. */
export const hasRoles = (template: PoseTemplate): boolean => template.description.includes('{a}');

/** Find poses matching a text query. Returns at most `limit` results. */
export function searchPoses(query: string, limit = 12): PoseTemplate[] {
  const q = query.toLowerCase().trim();
  if (!q) return POSE_VOCABULARY.slice(0, limit);
  return POSE_VOCABULARY.filter(
    (p) =>
      p.name.toLowerCase().includes(q) ||
      p.description.toLowerCase().includes(q) ||
      p.category.toLowerCase().includes(q) ||
      p.tags.some((t) => t.includes(q))
  ).slice(0, limit);
}

/** Skeleton connections for SVG rendering (pairs of joint indices). */
export const SKELETON_CONNECTIONS: [number, number][] = [
  // Head
  [0, 1], [0, 2],   // nose → eyes
  [1, 3], [2, 4],   // eyes → ears
  // Torso
  [5, 6],           // shoulders
  [5, 11], [6, 12], // shoulders → hips
  [11, 12],         // hips
  // Left arm
  [5, 7], [7, 9],
  // Right arm
  [6, 8], [8, 10],
  // Left leg
  [11, 13], [13, 15],
  // Right leg
  [12, 14], [14, 16],
];
