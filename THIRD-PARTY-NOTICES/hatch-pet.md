# hatch-pet

Corral's pet creation is adapted from the `hatch-pet` skill in [openai/skills](https://github.com/openai/skills/tree/main/skills/.curated/hatch-pet), licensed under Apache-2.0. The full license is in `hatch-pet-LICENSE`.

- `apps/studio/src/workbench/pet/prompts.ts`: the look, motion and style prompts, reworded for Corral and without the brand preset and the separate left-facing motion.
- `apps/studio/src/workbench/pet/frames.ts` and `easel.ts`: the background color choice, the background removal, the pose separation, the layout guide and the sheet assembly, rewritten in TypeScript from the skill's Python scripts. The blended-edge cleanup is Corral's own.
