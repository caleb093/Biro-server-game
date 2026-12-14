import { ArchetypeId } from "./archetypes";

// Skins: a different picture for a biro. Looks only, never physics.
// Every biro also has its default look, which isn't a skin (skin = null).
// Keep in sync with the frontend's components/pen-fight/skins.ts (which adds names
// and pictures). Prices are in economy.ts.

export type SkinTier = "regular" | "rare" | "legendary";

export const SKINS = {
    "bic-galaxy": { biro: "bic", tier: "regular" },
    "bic-marble": { biro: "bic", tier: "regular" },
    "bic-carbon": { biro: "bic", tier: "rare" },
    "bic-wood": { biro: "bic", tier: "rare" },
    "bic-lava": { biro: "bic", tier: "legendary" },
    "bic-toxic": { biro: "bic", tier: "legendary" },

    "leo-neon": { biro: "leo", tier: "regular" },
    "leo-sakura": { biro: "leo", tier: "regular" },
    "leo-glitch": { biro: "leo", tier: "rare" },
    "leo-tokyo": { biro: "leo", tier: "rare" },
    "leo-cyberpunk": { biro: "leo", tier: "legendary" },
    "leo-heartbeat": { biro: "leo", tier: "legendary" },

    "lucky-flag": { biro: "lucky", tier: "regular" },
    "lucky-laser": { biro: "lucky", tier: "regular" },
    "lucky-candy": { biro: "lucky", tier: "rare" },
    "lucky-sunset": { biro: "lucky", tier: "rare" },
    "lucky-camo": { biro: "lucky", tier: "legendary" },
    "lucky-galaxy": { biro: "lucky", tier: "legendary" },

    "racer-slush": { biro: "racer", tier: "regular" },
    "racer-thread": { biro: "racer", tier: "regular" },
    "racer-checkered": { biro: "racer", tier: "rare" },
    "racer-gold": { biro: "racer", tier: "rare" },
    "racer-inferno": { biro: "racer", tier: "legendary" },
    "racer-space-racer": { biro: "racer", tier: "legendary" },

    "multi-crystal": { biro: "multi", tier: "regular" },
    "multi-titanium": { biro: "multi", tier: "regular" },
    "multi-cloud": { biro: "multi", tier: "rare" },
    "multi-flames": { biro: "multi", tier: "rare" },
    "multi-circuit": { biro: "multi", tier: "legendary" },
    "multi-scales": { biro: "multi", tier: "legendary" },
} as const satisfies Record<string, { biro: ArchetypeId; tier: SkinTier }>;

export type SkinId = keyof typeof SKINS;
export const SKIN_IDS = Object.keys(SKINS) as SkinId[];

export const isSkinId = (v: unknown): v is SkinId => typeof v === "string" && Object.hasOwn(SKINS, v);
