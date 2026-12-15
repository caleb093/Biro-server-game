import mongoose, { Schema, Types, HydratedDocument } from "mongoose";
import { ARCHETYPE_IDS, ArchetypeId } from "../game/archetypes";
import { SKIN_IDS, SkinId } from "../game/skins";
import { TRAIL_IDS, TrailId } from "../game/trails";
import { Loadout } from "../game/types";

// A direct invite from one player to another. Lives in MongoDB (not memory)
// because the invited player may be offline — they see it next time they open
// the challenges list. Accepting/declining/cancelling deletes the document;
// unanswered ones are purged by the TTL index on expiresAt.

export const CHALLENGE_TTL_MS = 24 * 60 * 60 * 1000;
export const CHALLENGE_MESSAGE_MAX = 140;

export interface IChallenge {
    from: Types.ObjectId;
    fromUsername: string;
    to: Types.ObjectId;
    toUsername: string;
    archetype: ArchetypeId; // the challenger's biro, locked in when sending
    skin: SkinId | null;    // and its skin (null = default look)
    trail: TrailId | null;  // and their trail (null = none)
    message: string;
    expiresAt: Date;
    createdAt: Date;
}

// The challenger's loadout, locked in when sending. (Older documents may lack the looks.)
export const challengeLoadout = (c: Pick<IChallenge, "archetype" | "skin" | "trail">): Loadout =>
    ({ archetype: c.archetype, skin: c.skin ?? null, trail: c.trail ?? null });

export type ChallengeDocument = HydratedDocument<IChallenge>;

const challengeSchema = new Schema<IChallenge>(
    {
        from: { type: Schema.Types.ObjectId, ref: "User", required: true },
        fromUsername: { type: String, required: true },
        to: { type: Schema.Types.ObjectId, ref: "User", required: true },
        toUsername: { type: String, required: true },
        archetype: { type: String, enum: ARCHETYPE_IDS, required: true },
        skin: { type: String, enum: [...SKIN_IDS, null], default: null },
        trail: { type: String, enum: [...TRAIL_IDS, null], default: null },
        message: { type: String, default: "", maxlength: CHALLENGE_MESSAGE_MAX },
        expiresAt: { type: Date, required: true },
    },
    { timestamps: { createdAt: true, updatedAt: false } }
);

// One pending challenge per direction between two players.
challengeSchema.index({ from: 1, to: 1 }, { unique: true });
challengeSchema.index({ to: 1, createdAt: -1 });
// TTL: MongoDB deletes the doc once expiresAt passes (sweeps ~every 60s, so
// queries still filter on expiresAt to hide the stragglers).
challengeSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export const Challenge = mongoose.model<IChallenge>("Challenge", challengeSchema);
