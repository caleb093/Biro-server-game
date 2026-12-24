import mongoose, { Schema, HydratedDocument, Types } from "mongoose";
import { NEW_PLAYER_RATING, PlayerRating, RANKED_MIN_GAMES } from "../game/rating";
import { ARCHETYPE_IDS, ArchetypeId } from "../game/archetypes";
import { SKIN_IDS, SkinId } from "../game/skins";
import { TRAIL_IDS, TrailId } from "../game/trails";

export interface IUserStats {
    played: number;
    wins: number;
    losses: number;
    draws: number;
}

// Glicko-2 rating from online matches (see game/rating.ts). Accounts made before
// ratings existed have no `rating` until their first rated match (or the backfill
// script) — read it with ratingOf().
export type IUserRating = PlayerRating;

// Set while an account is banned: it can't log in, use the API or connect, and is
// off the leaderboard. Lifted by an admin (unban), which clears it.
export interface IUserBan {
    at: Date;
    reason: string;
    by: Types.ObjectId; // the admin who banned them (models/adminSchema.ts)
}

// Where a Beat the Dev prize goes (managers/beatDev.ts). Checked with the bank
// (services/flutterwave.ts) when it's added, then locked: only an admin can clear it.
// Private: never sent to clients except masked (bank, name, last 4 digits).
export interface IPayoutAccount {
    bankCode: string;
    bankName: string;
    accountNumber: string; // 10-digit NUBAN
    accountName: string;   // as the bank has it
    verifiedAt: Date;
}

export interface IUser {
    username: string;       // display casing, as the player typed it
    usernameLower: string;  // unique key — usernames are case-insensitive
    passwordHash: string;   // scrypt hash, never selected by default
    email?: string;         // optional, for password resets — private, never sent to clients
    stats: IUserStats;      // online PvP results only
    rating: IUserRating;    // online PvP only
    coins: number;          // earned from online matches, spent on biros (game/economy.ts)
    ownedBiros: ArchetypeId[]; // biros bought with coins (the free ones aren't listed)
    ownedSkins: SkinId[];
    ownedTrails: TrailId[];
    bonusDay: string | null;   // "YYYY-MM-DD" of the last first-win-of-the-day bonus
    appliedMatchIds: string[]; // last few match ids already counted in stats + rating (makes result writes retry-safe)
    lastSeenAt: Date | null;   // last time they came online or went offline (had the game open); null = not since this was added
    ban: IUserBan | null;
    payoutAccount?: IPayoutAccount; // never selected by default
    createdAt: Date;
    updatedAt: Date;
}

export type UserDocument = HydratedDocument<IUser>;

// Deliberately loose: one @, no spaces, a dot in the domain. Real validation is the reset email arriving.
export const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// 3–20 chars, letters / digits / underscore.
export const USERNAME_REGEX = /^[a-zA-Z0-9_]{3,20}$/;

const statsSchema = new Schema<IUserStats>(
    {
        played: { type: Number, default: 0 },
        wins: { type: Number, default: 0 },
        losses: { type: Number, default: 0 },
        draws: { type: Number, default: 0 },
    },
    { _id: false }
);

const ratingSchema = new Schema<IUserRating>(
    {
        value: { type: Number, default: NEW_PLAYER_RATING.value },
        rd: { type: Number, default: NEW_PLAYER_RATING.rd },
        vol: { type: Number, default: NEW_PLAYER_RATING.vol },
        games: { type: Number, default: 0 },
        ratedAt: { type: Date, default: null },
    },
    { _id: false }
);

// A player's rating, or the starting one for an account that has never been rated.
// Reads field by field so it works on a lean object and on a Mongoose subdocument
// alike (spreading a subdocument would copy its internals, not the fields).
export function ratingOf(user: { rating?: Partial<IUserRating> | null }): IUserRating {
    const r = user.rating;
    return {
        value: r?.value ?? NEW_PLAYER_RATING.value,
        rd: r?.rd ?? NEW_PLAYER_RATING.rd,
        vol: r?.vol ?? NEW_PLAYER_RATING.vol,
        games: r?.games ?? NEW_PLAYER_RATING.games,
        ratedAt: r?.ratedAt ?? NEW_PLAYER_RATING.ratedAt,
    };
}

const banSchema = new Schema<IUserBan>(
    {
        at: { type: Date, required: true },
        reason: { type: String, required: true, maxlength: 200 },
        by: { type: Schema.Types.ObjectId, ref: "Admin", required: true },
    },
    { _id: false }
);

const payoutAccountSchema = new Schema<IPayoutAccount>(
    {
        bankCode: { type: String, required: true },
        bankName: { type: String, required: true },
        accountNumber: { type: String, required: true, match: /^\d{10}$/ },
        accountName: { type: String, required: true },
        verifiedAt: { type: Date, required: true },
    },
    { _id: false }
);

const userSchema = new Schema<IUser>(
    {
        username: { type: String, required: true, trim: true, match: USERNAME_REGEX },
        usernameLower: { type: String, required: true, unique: true },
        passwordHash: { type: String, required: true, select: false },
        email: { type: String, trim: true, lowercase: true, maxlength: 254, select: false },
        stats: { type: statsSchema, default: () => ({}) },
        rating: { type: ratingSchema, default: () => ({}) },
        coins: { type: Number, default: 0, min: 0 },
        ownedBiros: { type: [{ type: String, enum: ARCHETYPE_IDS }], default: [] },
        ownedSkins: { type: [{ type: String, enum: SKIN_IDS }], default: [] },
        ownedTrails: { type: [{ type: String, enum: TRAIL_IDS }], default: [] },
        bonusDay: { type: String, default: null },
        appliedMatchIds: { type: [String], select: false, default: undefined },
        lastSeenAt: { type: Date, default: null },
        ban: { type: banSchema, default: null },
        payoutAccount: { type: payoutAccountSchema, default: undefined, select: false },
    },
    { timestamps: true }
);

// Leaderboard: rank by rating (ties broken by a stable _id). Partial — only
// players past their provisional matches are on the board, so the index stays
// small however many accounts exist. Queries must include RANKED (or a stricter
// bound) to use it. (Replaces the old wins index, named "leaderboard"; the
// backfill script drops that one.)
export const RANKED = { "rating.games": { $gte: RANKED_MIN_GAMES } };
export const LEADERBOARD_SORT = { "rating.value": -1, _id: 1 } as const;
userSchema.index(LEADERBOARD_SORT, { name: "leaderboard_rating", partialFilterExpression: RANKED });

// Admin: who's been around lately ("active in the last 7 days"), newest first.
userSchema.index({ lastSeenAt: -1 }, { name: "last_seen" });

// Admin: banned accounts, most recent first. Partial — only banned accounts are in it.
// Queries must include { "ban.at": { $exists: true } } to use it.
export const BANNED = { "ban.at": { $exists: true } };
userSchema.index({ "ban.at": -1 }, { name: "banned", partialFilterExpression: BANNED });

// One account per email, so a password reset always finds exactly one account.
// Partial — accounts without an email don't take part, however many there are.
userSchema.index(
    { email: 1 },
    { name: "email_unique", unique: true, partialFilterExpression: { email: { $type: "string" } } }
);

// One player per bank account (Beat the Dev prizes). Partial — only accounts with one take part.
userSchema.index(
    { "payoutAccount.bankCode": 1, "payoutAccount.accountNumber": 1 },
    { name: "payout_account_unique", unique: true, partialFilterExpression: { "payoutAccount.accountNumber": { $type: "string" } } }
);

// Keep the lookup key in sync with the display name.
userSchema.pre("validate", function () {
    if (this.username) this.usernameLower = this.username.toLowerCase();
});

// Public shape sent to clients — never includes the password hash.
export function toPublicUser(user: Pick<UserDocument, "_id" | "username" | "stats" | "createdAt" | "coins" | "ownedBiros" | "ownedSkins" | "ownedTrails">) {
    return {
        id: user._id.toString(),
        username: user.username,
        stats: user.stats,
        coins: user.coins ?? 0,
        ownedBiros: [...(user.ownedBiros ?? [])], // bought biros only; the free ones aren't listed
        ownedSkins: [...(user.ownedSkins ?? [])],
        ownedTrails: [...(user.ownedTrails ?? [])],
        createdAt: user.createdAt,
    };
}

const User = mongoose.model<IUser>("User", userSchema);

export default User;
