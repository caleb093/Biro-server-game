import { SkinTier } from "./skins";

// Flick trails: the streak a biro leaves behind as it slides across the desk. Looks
// only, never physics. Unlike skins, a trail isn't tied to a biro: it goes with
// whichever biro the player picks. null = no trail.
// Keep in sync with the frontend's components/pen-fight/trails.ts (which adds names
// and draws them). Prices are in economy.ts.

export const TRAILS = {
    "ink-spill": { tier: "regular" },
    "chalk-dust": { tier: "regular" },
    "green-white-green": { tier: "rare" },
    "rainbow": { tier: "rare" },
    "fire": { tier: "legendary" },
    "shine-shine": { tier: "legendary" },
} as const satisfies Record<string, { tier: SkinTier }>;

export type TrailId = keyof typeof TRAILS;
export const TRAIL_IDS = Object.keys(TRAILS) as TrailId[];

export const isTrailId = (v: unknown): v is TrailId => typeof v === "string" && Object.hasOwn(TRAILS, v);
