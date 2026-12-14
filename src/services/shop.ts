import User from "../models/userSchema";
import { ArchetypeId } from "../game/archetypes";
import { BIRO_PRICES, isFreeBiro } from "../game/economy";

// Buying biros with coins, and checking who owns what. Ownership is enforced on
// the server (picking a biro online, sending a challenge), so editing the game
// in the browser can't unlock anything.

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

export async function userOwnsBiro(userId: string, id: ArchetypeId): Promise<boolean> {
    if (isFreeBiro(id)) return true;
    return (await User.exists({ _id: userId, ownedBiros: id })) !== null;
}
