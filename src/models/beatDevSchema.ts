import mongoose, { Schema, Types } from "mongoose";
import { MatchEndReason } from "./matchSchema";

// Beat the Dev: players line up to play the Dev (the game's owner) for a cash prize.
// The queue itself is in memory (managers/beatDev.ts); these are what's kept.

// ── Settings: one document, edited from the admin site ───────────────────────

//   off     — not running; the banner is hidden
//   live    — taking players until the slots are used up
//   closing — no new players; the people already waiting still get their match,
//             then it switches itself off
export type BeatDevStatus = "off" | "live" | "closing";

export interface IBeatDevSettings {
    status: BeatDevStatus;
    slots: number;          // players per batch: waiting + playing + played since batchStartedAt
    prize: number;          // naira, for a win, shown on the banner
    batchStartedAt: Date | null; // "Open again" starts a new batch
    devUser: Types.ObjectId | null; // the game account the Dev plays from
    devUsername: string | null;
    updatedAt: Date;
}

const settingsSchema = new Schema<IBeatDevSettings>(
    {
        status: { type: String, enum: ["off", "live", "closing"], default: "off" },
        slots: { type: Number, default: 20, min: 1 },
        prize: { type: Number, default: 0, min: 0 },
        batchStartedAt: { type: Date, default: null },
        devUser: { type: Schema.Types.ObjectId, ref: "User", default: null },
        devUsername: { type: String, default: null },
    },
    { timestamps: { createdAt: false, updatedAt: true } }
);

export const BeatDevSettings = mongoose.model<IBeatDevSettings>("BeatDevSettings", settingsSchema);

// ── Plays: one per match against the Dev ─────────────────────────────────────

// The bank account a prize goes to, as it was when the match started.
export interface IBankSnapshot {
    bankCode: string;
    bankName: string;
    accountNumber: string;
    accountName: string;
}

//   playing — the match is on
//   win / loss / draw — how it ended (only a win has a prize)
//   void    — it broke on the Dev's side (the Dev left, gave up or went idle, or
//             both dropped, or the server restarted): it doesn't count, and the
//             player went back to the front of the queue
export type BeatDevResult = "playing" | "win" | "loss" | "draw" | "void";
export const BEAT_DEV_RESULTS: BeatDevResult[] = ["playing", "win", "loss", "draw", "void"];

export type PayoutStatus = "pending" | "paid";

export interface IPayout {
    amount: number;          // naira — the prize when the match started
    status: PayoutStatus;
    reference: string | null; // the bank transfer reference, once paid
    paidAt: Date | null;
    paidBy: Types.ObjectId | null; // admin (models/adminSchema.ts)
}

export interface IBeatDevPlay {
    user: Types.ObjectId;
    username: string;
    bank: IBankSnapshot;
    prize: number;
    matchId: string | null;  // set straight after the match is created
    result: BeatDevResult;
    endReason: MatchEndReason | null;
    scores: { player: number; dev: number } | null; // rounds won
    // Whether this play uses up the player's one go (and their bank account's).
    // True while playing and after a real result; false once void, or after an
    // admin reset (all players, or just this one).
    counts: boolean;
    resetAt: Date | null;
    payout: IPayout | null;  // wins only
    startedAt: Date;
    endedAt: Date | null;
}

const payoutSchema = new Schema<IPayout>(
    {
        amount: { type: Number, required: true, min: 0 },
        status: { type: String, enum: ["pending", "paid"], default: "pending" },
        reference: { type: String, default: null, maxlength: 100 },
        paidAt: { type: Date, default: null },
        paidBy: { type: Schema.Types.ObjectId, ref: "Admin", default: null },
    },
    { _id: false }
);

const bankSchema = new Schema<IBankSnapshot>(
    {
        bankCode: { type: String, required: true },
        bankName: { type: String, required: true },
        accountNumber: { type: String, required: true },
        accountName: { type: String, required: true },
    },
    { _id: false }
);

const playSchema = new Schema<IBeatDevPlay>({
    user: { type: Schema.Types.ObjectId, ref: "User", required: true },
    username: { type: String, required: true },
    bank: { type: bankSchema, required: true },
    prize: { type: Number, required: true, min: 0 },
    matchId: { type: String, default: null },
    result: { type: String, enum: BEAT_DEV_RESULTS, default: "playing" },
    endReason: { type: String, default: null },
    scores: { type: new Schema({ player: Number, dev: Number }, { _id: false }), default: null },
    counts: { type: Boolean, default: true },
    resetAt: { type: Date, default: null },
    payout: { type: payoutSchema, default: null },
    startedAt: { type: Date, required: true },
    endedAt: { type: Date, default: null },
});

// One go per player and per bank account, enforced by the database: only plays
// that still count take part, so a reset (or a void match) frees them again.
const COUNTING = { partialFilterExpression: { counts: true }, unique: true };
playSchema.index({ user: 1 }, { name: "one_go_per_player", ...COUNTING });
playSchema.index({ "bank.bankCode": 1, "bank.accountNumber": 1 }, { name: "one_go_per_bank_account", ...COUNTING });
// Admin: a player's history, the payouts list, and the batch count.
playSchema.index({ user: 1, startedAt: -1 });
playSchema.index({ "payout.status": 1, startedAt: -1 }, { partialFilterExpression: { result: "win" } });
playSchema.index({ startedAt: -1 });

export const BeatDevPlay = mongoose.model<IBeatDevPlay>("BeatDevPlay", playSchema);
