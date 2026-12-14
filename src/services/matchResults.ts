import { Match, IMatch, IRatingBefore } from "../models/matchSchema";
import User, { IUserRating, ratingOf } from "../models/userSchema";
import { ArchetypeId } from "../game/archetypes";
import { RANKED_MIN_GAMES, rateMatch } from "../game/rating";
import { invalidateLeaderboard } from "./leaderboard";

// Writes a finished match: the history record + both players' stats and ratings
// (which the leaderboard reads). Retried with backoff so a short database blip
// doesn't lose a result, and idempotent so a retry never double-counts:
//   • the Match record has a unique matchId → a repeat insert is a no-op;
//   • each user's stats + rating only change if this matchId isn't already in
//     their appliedMatchIds (kept to the last 20), in the same atomic update.
//
// Ratings: each player is rated against the opponent's rating as the match ended.
// That snapshot is saved in the Match record on the first attempt, and a retry
// reuses it — by then one player may already be updated, and rating against
// their new rating would be wrong. A player's own rating is re-read every attempt
// and only written if it hasn't changed since the read (games count as a
// version), so two results landing at once can't overwrite each other.
// Abandoned matches (both players gone) aren't counted at all.

export interface MatchResult {
    matchId: string;
    source: IMatch["source"];
    players: { userId: string; username: string; seat: 1 | 2; archetype: ArchetypeId | null }[];
    winnerUserId: string | null; // null = draw
    scores: { p1: number; p2: number };
    rounds: number;
    endReason: IMatch["endReason"];
    startedAt: Date;
    endedAt: Date;
}

// What a player's rating did, for the match-over screen.
export interface RatingChange {
    userId: string;
    before: number;       // rounded, as shown
    after: number;
    gamesToRank: number;  // rated matches still needed to reach the leaderboard (0 = ranked)
}

const RETRY_DELAYS_MS = [1_000, 5_000, 15_000];
const APPLIED_IDS_KEPT = 20;

export async function recordMatchResult(result: MatchResult): Promise<RatingChange[]> {
    for (let attempt = 0; ; attempt++) {
        try {
            return await writeResult(result);
        } catch (err: any) {
            if (attempt >= RETRY_DELAYS_MS.length) throw err;
            console.warn(`[results] saving ${result.matchId} failed (attempt ${attempt + 1}), retrying: ${err?.message}`);
            await new Promise((r) => setTimeout(r, RETRY_DELAYS_MS[attempt]));
        }
    }
}

const snapshotOf = (r: IUserRating): IRatingBefore => ({ value: r.value, rd: r.rd, vol: r.vol, ratedAt: r.ratedAt });

async function writeResult(r: MatchResult): Promise<RatingChange[]> {
    const rated = r.endReason !== "abandoned";

    // Both players' current ratings (and whether an earlier attempt already counted this match).
    const users = rated
        ? await User.find({ _id: { $in: r.players.map((p) => p.userId) } })
              .select({ rating: 1, appliedMatchIds: 1 })
              .lean()
        : [];
    const current = new Map(users.map((u) => [u._id.toString(), u]));
    const opponentRating = new Map(r.players.map((p) => [p.userId, snapshotOf(ratingOf(current.get(p.userId) ?? {}))]));

    try {
        await Match.create({
            matchId: r.matchId,
            source: r.source,
            players: r.players.map((p) => ({
                user: p.userId,
                username: p.username,
                seat: p.seat,
                archetype: p.archetype,
                ratingBefore: rated ? opponentRating.get(p.userId) : undefined,
            })),
            winner: r.winnerUserId,
            scores: r.scores,
            rounds: r.rounds,
            endReason: r.endReason,
            startedAt: r.startedAt,
            endedAt: r.endedAt,
        });
    } catch (err: any) {
        if (err?.code !== 11000) throw err;
        // Saved by an earlier attempt: rate against the ratings it recorded.
        if (rated) {
            const saved = await Match.findOne({ matchId: r.matchId }).select({ players: 1 }).lean();
            for (const p of saved?.players ?? []) {
                if (p.ratingBefore) opponentRating.set(p.user.toString(), p.ratingBefore);
            }
        }
    }

    // Nobody played it out — keep the record, but leave stats and ratings alone.
    if (!rated) return [];

    const changes: RatingChange[] = [];
    for (const p of r.players) {
        const user = current.get(p.userId);
        if (!user || user.appliedMatchIds?.includes(r.matchId)) continue; // account gone, or already counted

        const opponent = r.players.find((o) => o.userId !== p.userId)!;
        const score = r.winnerUserId === null ? 0.5 : r.winnerUserId === p.userId ? 1 : 0;
        const outcome = score === 0.5 ? "draws" : score === 1 ? "wins" : "losses";
        const before = ratingOf(user);
        const after = rateMatch(before, opponentRating.get(opponent.userId)!, score, r.endedAt);

        const res = await User.updateOne(
            {
                _id: p.userId,
                appliedMatchIds: { $ne: r.matchId },
                // Only if the rating is still the one we just read.
                ...(user.rating ? { "rating.games": before.games } : { rating: { $exists: false } }),
            },
            {
                $inc: { "stats.played": 1, [`stats.${outcome}`]: 1 },
                $set: { rating: after },
                $push: { appliedMatchIds: { $each: [r.matchId], $slice: -APPLIED_IDS_KEPT } },
            }
        );
        if (res.matchedCount === 0) throw new Error(`${p.username}'s rating changed while saving`); // retry re-reads it

        changes.push({
            userId: p.userId,
            before: Math.round(before.value),
            after: Math.round(after.value),
            gamesToRank: Math.max(0, RANKED_MIN_GAMES - after.games),
        });
    }

    invalidateLeaderboard();
    return changes;
}
