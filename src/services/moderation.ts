import User from "../models/userSchema";
import { Challenge } from "../models/challengeSchema";
import { matchManager } from "../managers/matchManager";
import { matchmaker } from "../managers/matchmaker";
import { beatDev } from "../managers/beatDev";
import { disconnectUser } from "../sockets";
import { invalidateLeaderboard } from "./leaderboard";
import { logAdminCoins } from "./coinHistory";
import { bestEffort } from "../utils/bestEffort";

// Admin actions on a player: ban, unban, add or take coins. The controller checks
// who may do what and writes the audit log.

export const MAX_COIN_CHANGE = 100_000; // per adjustment, either way

export type BanResult =
    | { ok: true; forfeitedMatchId: string | null }
    | { ok: false; error: "USER_NOT_FOUND" | "ALREADY_BANNED" };

// Ban: saved first, then the player is put out of the game straight away — a live
// match is forfeited (the opponent wins), they leave the queue, every socket is
// closed (that closes rematch offers and held challenges as usual), they're out of
// the Beat the Dev queue, and their
// pending challenges are deleted. From then on they can't log in, use the API or
// connect, and they're off the leaderboard.
export async function banUser(userId: string, reason: string, adminId: string): Promise<BanResult> {
    const saved = await User.updateOne({ _id: userId, ban: null }, { $set: { ban: { at: new Date(), reason, by: adminId } } });
    if (saved.matchedCount === 0) {
        return { ok: false, error: (await User.exists({ _id: userId })) ? "ALREADY_BANNED" : "USER_NOT_FOUND" };
    }
    invalidateLeaderboard();

    matchmaker.leave(userId);
    beatDev.kick(userId);
    const match = matchManager.getMatchForUser(userId);
    if (match) matchManager.forfeit(match.id, userId); // while still connected, so they see it end
    disconnectUser(userId);
    await bestEffort(`deleting challenges of banned ${userId}`, () => Challenge.deleteMany({ $or: [{ from: userId }, { to: userId }] }));

    return { ok: true, forfeitedMatchId: match?.id ?? null };
}

export async function unbanUser(userId: string): Promise<{ ok: true } | { ok: false; error: "USER_NOT_FOUND" | "NOT_BANNED" }> {
    const saved = await User.updateOne({ _id: userId, ban: { $ne: null } }, { $set: { ban: null } });
    if (saved.matchedCount === 0) {
        return { ok: false, error: (await User.exists({ _id: userId })) ? "NOT_BANNED" : "USER_NOT_FOUND" };
    }
    invalidateLeaderboard();
    return { ok: true };
}

export type CoinChangeResult =
    | { ok: true; balance: number }
    | { ok: false; error: "USER_NOT_FOUND" | "NOT_ENOUGH_COINS"; coins?: number };

// Add (amount > 0) or take (amount < 0) coins, in one atomic update that never
// takes a balance below zero. Logged in the coin history as type "admin".
export async function changeCoins(userId: string, amount: number, adminId: string, note: string): Promise<CoinChangeResult> {
    const updated = await User.findOneAndUpdate(
        amount < 0 ? { _id: userId, coins: { $gte: -amount } } : { _id: userId },
        { $inc: { coins: amount } },
        { returnDocument: "after", projection: { coins: 1 } }
    ).lean();
    if (!updated) {
        const user = await User.findById(userId).select({ coins: 1 }).lean();
        return user ? { ok: false, error: "NOT_ENOUGH_COINS", coins: user.coins ?? 0 } : { ok: false, error: "USER_NOT_FOUND" };
    }
    await logAdminCoins(userId, amount, updated.coins, adminId, note);
    return { ok: true, balance: updated.coins };
}
