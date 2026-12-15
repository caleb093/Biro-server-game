// Coins and biro prices. Pure rules only: no database here (see
// services/matchResults.ts for paying out coins, controllers/shopController.ts
// for buying).
//
// Coins are earned from online matches only. vs Computer runs entirely in the
// browser, so the server can't tell a real win from a faked one.

import { ArchetypeId } from "./archetypes";
import { SKINS, SkinId, SkinTier } from "./skins";
import { TRAILS, TrailId } from "./trails";
import { MatchEndReason } from "../models/matchSchema";

// What each biro costs. 0 = everyone has it. Keep in sync with `price` in the
// frontend's archetypes.ts (it shows these numbers; this copy is what's charged).
export const BIRO_PRICES: Record<ArchetypeId, number> = {
    lucky: 0,
    leo: 0,
    bic: 900,     // shown as "Bik"
    racer: 1700,
    multi: 1700,
};

export const isFreeBiro = (id: ArchetypeId) => BIRO_PRICES[id] === 0;

export const ownsBiro = (owned: readonly string[] | null | undefined, id: ArchetypeId) =>
    isFreeBiro(id) || (owned ?? []).includes(id);

// Skin prices by tier, the same for every biro. Legendary skins are real money only
// (null = can't be bought with coins; on sale once card payments are added).
// Keep in sync with SKIN_PRICES in the frontend's skins.ts.
export const SKIN_PRICES: Record<SkinTier, number | null> = {
    regular: 400,
    rare: 800,
    legendary: null,
};

export const skinPrice = (id: SkinId) => SKIN_PRICES[SKINS[id].tier];

// Trail prices by tier; legendary is real money only, as with skins.
// Keep in sync with TRAIL_PRICES in the frontend's trails.ts.
export const TRAIL_PRICES: Record<SkinTier, number | null> = {
    regular: 400,
    rare: 800,
    legendary: null,
};

export const trailPrice = (id: TrailId) => TRAIL_PRICES[TRAILS[id].tier];

export const MATCH_COINS = {
    win: 30,
    draw: 15,
    loss: 10,          // only for a match played to the end — leaving pays nothing
    firstWinOfDay: 20, // extra, on the first win of each day
};

// The daily bonus resets at midnight West Africa Time (UTC+1).
const BONUS_DAY_UTC_OFFSET_HOURS = 1;

// The day (as "YYYY-MM-DD") a moment falls on, for the first-win-of-the-day bonus.
export const bonusDay = (at: Date) =>
    new Date(at.getTime() + BONUS_DAY_UTC_OFFSET_HOURS * 3_600_000).toISOString().slice(0, 10);

export interface MatchCoins {
    earned: number; // total, bonus included
    bonus: number;  // the first-win-of-the-day part of `earned`
}

export function coinsForMatch(opts: {
    score: number;            // 1 win, 0.5 draw, 0 loss
    endReason: MatchEndReason;
    anyFlicks: boolean;       // false = it ended before anyone flicked (e.g. a forfeit during biro selection)
    bonusClaimedToday: boolean;
}): MatchCoins {
    // Nothing was played: paying out here would let two accounts farm coins with instant forfeits.
    if (!opts.anyFlicks || opts.endReason === "abandoned") return { earned: 0, bonus: 0 };
    if (opts.score === 1) {
        const bonus = opts.bonusClaimedToday ? 0 : MATCH_COINS.firstWinOfDay;
        return { earned: MATCH_COINS.win + bonus, bonus };
    }
    if (opts.score === 0.5) return { earned: MATCH_COINS.draw, bonus: 0 };
    return { earned: opts.endReason === "normal" ? MATCH_COINS.loss : 0, bonus: 0 };
}
