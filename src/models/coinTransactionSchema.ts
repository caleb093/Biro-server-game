import mongoose, { Schema, Types } from "mongoose";

// Coin history: one record per coins earned or spent, for the admin site (economy
// page, a player's history, "where did my coins go?"). History only: the balance
// itself lives on the user (users.coins) and is what's charged. Written by
// services/coinHistory.ts after the balance has changed.

// match = coins from an online match (bonus included); biro/skin/trail = bought one;
// admin = an admin added or took coins (with a note saying why).
export type CoinTransactionType = "match" | "biro" | "skin" | "trail" | "admin";
export const COIN_TRANSACTION_TYPES: CoinTransactionType[] = ["match", "biro", "skin", "trail", "admin"];

export interface ICoinTransaction {
    user: Types.ObjectId;
    type: CoinTransactionType;
    amount: number;        // + earned, − spent
    balance: number;       // the player's coins right after
    matchId?: string;      // type "match"
    bonus?: number;        // type "match": the first-win-of-the-day part of `amount`
    item?: string;         // types biro/skin/trail: what was bought (its id)
    by?: Types.ObjectId;   // type "admin": the admin who did it (models/adminSchema.ts)
    note?: string;         // type "admin": why
    createdAt: Date;
}

const coinTransactionSchema = new Schema<ICoinTransaction>(
    {
        user: { type: Schema.Types.ObjectId, ref: "User", required: true },
        type: { type: String, enum: COIN_TRANSACTION_TYPES, required: true },
        amount: { type: Number, required: true },
        balance: { type: Number, required: true },
        matchId: { type: String, default: undefined },
        bonus: { type: Number, default: undefined },
        item: { type: String, default: undefined },
        by: { type: Schema.Types.ObjectId, ref: "Admin", default: undefined },
        note: { type: String, default: undefined, maxlength: 200 },
    },
    { timestamps: { createdAt: true, updatedAt: false } }
);

// A player's history, newest first.
coinTransactionSchema.index({ user: 1, createdAt: -1 });
// Everyone's, newest first (economy page: coins earned/spent per day).
coinTransactionSchema.index({ createdAt: -1 });
// One record per player per match, so a retried result write can't log it twice.
coinTransactionSchema.index(
    { user: 1, matchId: 1 },
    { name: "one_per_match", unique: true, partialFilterExpression: { matchId: { $type: "string" } } }
);

export const CoinTransaction = mongoose.model<ICoinTransaction>("CoinTransaction", coinTransactionSchema);
