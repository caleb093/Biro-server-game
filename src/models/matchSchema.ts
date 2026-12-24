import mongoose, { Schema, Types } from "mongoose";
import { ARCHETYPE_IDS, ArchetypeId } from "../game/archetypes";
import { SKIN_IDS, SkinId } from "../game/skins";
import { TRAIL_IDS, TrailId } from "../game/trails";
import type { MatchSource } from "../game/types";

// Record of a finished online match. Live matches are held in memory by the
// match manager; only the final result is written here.

export type MatchEndReason = "normal" | "forfeit" | "disconnect" | "afk" | "abandoned";

// A player's rating at one moment. `ratingBefore`: as the match ended, before it
// counted (saved first, so a retried result write rates both players against the
// same opponent numbers). `ratingAfter`: once it counted.
export interface IRatingSnapshot {
    value: number;
    rd: number;
    vol: number;
    ratedAt: Date | null;
}

export interface IMatchPlayer {
    user: Types.ObjectId;
    username: string;
    seat: 1 | 2;
    archetype: ArchetypeId | null;
    skin?: SkinId | null;            // null = default look; absent on matches from before it was saved
    trail?: TrailId | null;          // null = no trail; likewise
    ratingBefore?: IRatingSnapshot;  // absent on abandoned (unrated) matches and on matches from before ratings
    ratingAfter?: IRatingSnapshot;   // likewise, and on matches from before it was saved
}

export interface IMatch {
    matchId: string;
    source: MatchSource;
    players: IMatchPlayer[];
    winner: Types.ObjectId | null; // null = draw
    scores: { p1: number; p2: number };
    rounds: number;
    endReason: MatchEndReason;
    startedAt: Date;
    endedAt: Date;
}

const ratingSnapshotSchema = new Schema<IRatingSnapshot>(
    {
        value: { type: Number, required: true },
        rd: { type: Number, required: true },
        vol: { type: Number, required: true },
        ratedAt: { type: Date, default: null },
    },
    { _id: false }
);

const matchPlayerSchema = new Schema<IMatchPlayer>(
    {
        user: { type: Schema.Types.ObjectId, ref: "User", required: true },
        username: { type: String, required: true },
        seat: { type: Number, enum: [1, 2], required: true },
        archetype: { type: String, enum: [...ARCHETYPE_IDS, null], default: null },
        skin: { type: String, enum: [...SKIN_IDS, null], default: undefined },
        trail: { type: String, enum: [...TRAIL_IDS, null], default: undefined },
        ratingBefore: { type: ratingSnapshotSchema, default: undefined },
        ratingAfter: { type: ratingSnapshotSchema, default: undefined },
    },
    { _id: false }
);

const matchSchema = new Schema<IMatch>({
    matchId: { type: String, required: true, unique: true },
    source: { type: String, enum: ["matchmaking", "challenge", "rematch", "beatdev"], required: true },
    players: { type: [matchPlayerSchema], required: true },
    winner: { type: Schema.Types.ObjectId, ref: "User", default: null },
    scores: {
        p1: { type: Number, required: true },
        p2: { type: Number, required: true },
    },
    rounds: { type: Number, required: true },
    endReason: { type: String, enum: ["normal", "forfeit", "disconnect", "afk", "abandoned"], required: true },
    startedAt: { type: Date, required: true },
    endedAt: { type: Date, required: true },
});

matchSchema.index({ "players.user": 1, endedAt: -1 });

export const Match = mongoose.model<IMatch>("Match", matchSchema);
