import { CoinTransaction, CoinTransactionType } from "../models/coinTransactionSchema";
import { bestEffort } from "../utils/bestEffort";

// Writes the coin history (models/coinTransactionSchema.ts). Called after the
// balance has already changed, and never fails the purchase or match result it
// records (see bestEffort).

// Coins from an online match. Keyed by player + match, so a retry never logs twice.
export function logMatchCoins(userId: string, matchId: string, amount: number, bonus: number, balance: number): Promise<void> {
    if (amount === 0) return Promise.resolve();
    return bestEffort(`coin history for match ${matchId}`, () =>
        CoinTransaction.updateOne(
            { user: userId, matchId },
            { $setOnInsert: { type: "match", amount, bonus, balance } }, // user + matchId come from the filter
            { upsert: true }
        )
    );
}

// Something bought with coins: `price` coins taken, `balance` left.
export function logPurchase(userId: string, type: Exclude<CoinTransactionType, "match" | "admin">, item: string, price: number, balance: number): Promise<void> {
    return bestEffort(`coin history for ${type} ${item}`, () =>
        CoinTransaction.create({ user: userId, type, item, amount: -price, balance })
    );
}

// An admin added (+) or took (−) coins.
export function logAdminCoins(userId: string, amount: number, balance: number, adminId: string, note: string): Promise<void> {
    return bestEffort(`coin history for admin change on ${userId}`, () =>
        CoinTransaction.create({ user: userId, type: "admin", amount, balance, by: adminId, note })
    );
}
