import User from "../models/userSchema";
import { ArchetypeId } from "../game/archetypes";
import { BIRO_PRICES, isFreeBiro, ownsBiro, skinPrice } from "../game/economy";
import { SKINS, SkinId } from "../game/skins";

// Buying biros and skins with coins, and checking who owns what. Ownership is
// enforced on the server (picking a biro online, sending a challenge), so editing
// the game in the browser can't unlock anything.

export type BuyResult =
    | { ok: true; coins: number; ownedBiros: ArchetypeId[] }
    | { ok: false; error: "ALREADY_OWNED" | "NOT_ENOUGH_COINS" | "USER_NOT_FOUND"; coins?: number };

export async function buyBiro(userId: string, id: ArchetypeId): Promise<BuyResult> {
    if (isFreeBiro(id)) return { ok: false, error: "ALREADY_OWNED" };
    const price = BIRO_PRICES[id];

    // One atomic update: only charges if they can afford it and don't already own it,
    // so a double click or two tabs can't buy twice or go below zero.
    const updated = await User.findOneAndUpdate(
        { _id: userId, coins: { $gte: price }, ownedBiros: { $ne: id } },
        { $inc: { coins: -price }, $push: { ownedBiros: id } },
        { returnDocument: "after", projection: { coins: 1, ownedBiros: 1 } }
    ).lean();
    if (updated) return { ok: true, coins: updated.coins, ownedBiros: updated.ownedBiros };

    // Didn't go through — find out why.
    const user = await User.findById(userId).select({ coins: 1, ownedBiros: 1 }).lean();
    if (!user) return { ok: false, error: "USER_NOT_FOUND" };
    if (user.ownedBiros?.includes(id)) return { ok: false, error: "ALREADY_OWNED" };
    return { ok: false, error: "NOT_ENOUGH_COINS", coins: user.coins ?? 0 };
}

export type SkinBuyResult =
    | { ok: true; coins: number; ownedSkins: SkinId[] }
    | { ok: false; error: "NOT_FOR_SALE" | "ALREADY_OWNED" | "BIRO_REQUIRED" | "NOT_ENOUGH_COINS" | "USER_NOT_FOUND"; coins?: number };

// Skins need their biro. Legendary skins aren't sold for coins.
export async function buySkin(userId: string, id: SkinId): Promise<SkinBuyResult> {
    const price = skinPrice(id);
    if (price === null) return { ok: false, error: "NOT_FOR_SALE" };
    const { biro } = SKINS[id];

    // Same single atomic update as buying a biro, plus "owns the biro" (free biros need no check).
    const updated = await User.findOneAndUpdate(
        { _id: userId, coins: { $gte: price }, ownedSkins: { $ne: id }, ...(isFreeBiro(biro) ? {} : { ownedBiros: biro }) },
        { $inc: { coins: -price }, $push: { ownedSkins: id } },
        { returnDocument: "after", projection: { coins: 1, ownedSkins: 1 } }
    ).lean();
    if (updated) return { ok: true, coins: updated.coins, ownedSkins: updated.ownedSkins };

    const user = await User.findById(userId).select({ coins: 1, ownedBiros: 1, ownedSkins: 1 }).lean();
    if (!user) return { ok: false, error: "USER_NOT_FOUND" };
    if (user.ownedSkins?.includes(id)) return { ok: false, error: "ALREADY_OWNED" };
    if (!ownsBiro(user.ownedBiros, biro)) return { ok: false, error: "BIRO_REQUIRED" };
    return { ok: false, error: "NOT_ENOUGH_COINS", coins: user.coins ?? 0 };
}

// Can this player use this biro (and skin, if any) online? Returns an error code, or
// null if they can. One database read, only when something paid is involved.
export async function checkLoadout(userId: string, biro: ArchetypeId, skin: SkinId | null): Promise<"BIRO_LOCKED" | "SKIN_LOCKED" | null> {
    if (skin !== null && SKINS[skin].biro !== biro) return "SKIN_LOCKED";
    if (isFreeBiro(biro) && skin === null) return null;
    const user = await User.findById(userId).select({ ownedBiros: 1, ownedSkins: 1 }).lean();
    if (!ownsBiro(user?.ownedBiros, biro)) return "BIRO_LOCKED";
    if (skin !== null && !user?.ownedSkins?.includes(skin)) return "SKIN_LOCKED";
    return null;
}
