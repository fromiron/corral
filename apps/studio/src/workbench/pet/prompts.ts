import { KEY_COLORS, type KeyName, PET_MOTIONS, type PetMotion, type PetStyle } from './motions.ts';

const ACTIONS: Record<PetMotion, string> = {
  idle: 'Calm low-distraction resting loop: subtle breathing, tiny blink, slight head/body bob, and only quiet persona-preserving motion.',
  'running-right':
    'Dragging-right loop: show directional movement to the right through body and limb poses only.',
  waving:
    'Greeting loop: paw or limb down, raised, tilted, and returning in a friendly attention gesture.',
  jumping:
    'Hover jump loop: anticipation, lift, airborne peak, descent, and settle through body height.',
  failed: 'Blocked/failed loop: slumped or deflated reaction with sad or closed eyes.',
  waiting: 'Needs-input loop: expectant asking pose for approval, help, or user input.',
  running:
    'Working loop: focused active-task processing, thinking, typing, scanning, or effortful concentration; not literal foot-running, jogging, sprinting, treadmill motion, raised knees, long steps, pumping arms, or directional travel.',
  review:
    'Ready-review loop: focused inspection of completed output with lean, blink, narrowed eyes, head tilt, or paw pose.',
};

const REQUIREMENTS: Record<PetMotion, readonly string[]> = {
  idle: [
    'CRITICAL: idle is the low-distraction baseline state and the first frame is also used as the reduced-motion static pet.',
    'Use only subtle idle motion: gentle breathing, a tiny blink, a slight head or body bob, a very small material sway, or another quiet motion that fits the pet persona.',
    'Keep the pet essentially in the same pose, facing direction, silhouette, markings, palette, and prop state across all 6 frames.',
    'Idle variation must stay calm but still read as animation; do not repeat effectively identical copies across the loop.',
    'Do not show waving, walking, running, jumping, talking, working, reviewing, emotional reactions, large gestures, item interactions, or new props.',
    'Feet, base, body, or object anchor should remain planted or nearly planted.',
    'The first and last frames should be very close visually so the loop feels calm and does not pop.',
  ],
  waving: [
    'Show the greeting through paw, hand, wing, or limb pose only.',
    'Do not draw wave marks, motion arcs, lines, sparkles, symbols, or floating effects around the gesture.',
  ],
  jumping: [
    'Show the jump through pose and vertical body position only: anticipation, lift, airborne peak, descent, settle.',
    'Do not draw ground shadows, contact shadows, drop shadows, oval shadows, landing marks, dust, smears, bounce pads, or motion marks under the pet.',
    'Keep the background outside the pet perfectly flat chroma key with no darker key-colored patches.',
  ],
  failed: [
    'Show failure through slumped pose, drooping ears/limbs, closed or sad eyes, and lower body position.',
    'Tears, small smoke puffs, or tiny stars are allowed only if attached to or overlapping the pet silhouette and kept inside the same frame slot.',
    'Do not draw red X marks, floating symbols, detached stars, separated smoke clouds, falling tear drops, dust, or other loose effects.',
  ],
  waiting: [
    'Show that the assistant needs approval, help, or user input through an expectant asking pose.',
    'Keep the motion patient and readable, without turning it into ordinary idle or review.',
  ],
  running: [
    'Show the pet actively working or processing, as if running a task: focused posture, busy hands or paws, purposeful bobbing, thinking motion, tool or prop motion only if already part of the pet identity, or other non-locomotion activity.',
    'Do not show literal foot-running, jogging, sprinting, treadmill motion, raised knees, long steps, pumping arms, directional travel, speed lines, dust clouds, floor shadows, motion trails, or detached motion effects.',
  ],
  review: [
    'Show review through lean, blink, narrowed eyes, head tilt, or paw/hand position.',
    'Do not add magnifying glasses, papers, code, UI, punctuation, symbols, or other new props unless they already exist in the base pet identity.',
  ],
  'running-right': [
    'Show directional drag movement to the right through body, limb, and prop movement only.',
    'The row must unmistakably face and travel right.',
    'The movement cadence must alternate visibly across the 8 frames instead of repeating one nearly static stride.',
    'Do not draw speed lines, dust clouds, floor shadows, motion trails, or detached motion effects.',
  ],
};

const PET_SAFE =
  'Pet-safe sprite: compact full-body mascot, readable in a 192x208 cell, clear silhouette, simple face, stable palette/materials, and crisp edges for chroma-key extraction.';

const STYLES: Record<PetStyle, string> = {
  auto: 'Infer the most appropriate pet-safe style from the user request and reference images, then keep that exact style consistent across every row.',
  pixel:
    'Pixel-art-adjacent digital mascot with a chunky silhouette, simple dark outline, limited palette, flat cel shading, and visible stepped edges.',
  plush:
    'Soft plush toy mascot with rounded stitched forms, fuzzy fabric feel, simple sewn details, and readable toy-like proportions.',
  clay: 'Handmade clay or polymer-clay mascot with rounded sculpted forms, soft material texture, simple features, and clean readable edges.',
  sticker:
    'Polished sticker mascot with bold clean shapes, crisp outline, flat colors, and minimal highlight detail.',
  'flat-vector':
    'Flat vector-style mascot with simple geometric forms, crisp color areas, clean outline, and minimal shading.',
  '3d-toy':
    'Stylized 3D toy mascot with smooth rounded forms, simple materials, clear silhouette, and no photoreal complexity.',
  painterly:
    'Painterly mascot with simplified brush texture, readable forms, stable palette, and enough edge clarity for clean extraction.',
};

export interface PetIdea {
  look: string;
  style: PetStyle;
  key: KeyName;
}

const styleOf = ({ style }: PetIdea) => `${PET_SAFE} Style \`${style}\`: ${STYLES[style]}`;
const keyOf = ({ key }: PetIdea) =>
  `#${KEY_COLORS[key].map((part) => part.toString(16).padStart(2, '0')).join('')}`.toUpperCase();
const lookOf = ({ look }: PetIdea) => look.trim() || 'the pet shown in the reference image';

export function portraitPrompt(idea: PetIdea) {
  const key = keyOf(idea);
  return `Create one clean full-body reference sprite for a digital pet.

Pet identity: ${lookOf(idea)}.
Style: ${styleOf(idea)}

Place a single centered pose on a perfectly flat pure ${idea.key} ${key} chroma-key background. Keep the full pet visible, compact, readable at 192x208, and easy to animate. Preserve the identity cues of an attached reference. No scenery, text, borders, checkerboard transparency, shadows, glows, detached effects, or extra props. Keep ${key} and close colors out of the pet, props, highlights, and effects.`;
}

export function motionPrompt(idea: PetIdea, motion: PetMotion) {
  const { frames } = PET_MOTIONS[motion];
  return `Create one horizontal animation strip for a digital pet, state \`${motion}\`.

The first attached image is the canonical pet: use it for identity. The second is a layout guide: use it only for slot count, spacing, centering, and padding, and do not draw it.

Output exactly ${frames} full-body frames in one left-to-right row on flat pure ${idea.key} ${keyOf(idea)}. Treat the row as ${frames} invisible equal-width slots: one centered complete pose per slot, evenly spaced, with no overlap, clipping, empty slots, labels, or borders.

Identity: same pet in every frame: ${lookOf(idea)}. Preserve silhouette, face, proportions, markings, palette, material, style, and props.
Style: ${styleOf(idea)}
Animation continuity: keep apparent pet scale and baseline stable within the row unless the state itself intentionally changes vertical position, such as \`jumping\`. Move the pose within the slot instead of redrawing the pet larger or smaller frame to frame.

State action: ${ACTIONS[motion]}

State requirements:
${REQUIREMENTS[motion].map((line) => `- ${line}`).join('\n')}

Clean extraction: crisp opaque edges, safe padding, no scenery, text, guide marks, checkerboard, shadows, glows, motion blur, speed lines, dust, detached effects, stray pixels, or chroma-key colors inside the pet.`;
}
