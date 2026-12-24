import { Match, IMatch, IRatingSnapshot } from "../models/matchSchema";
import User, { IUserRating, ratingOf } from "../models/userSchema";
import { ArchetypeId } from "../game/archetypes";
import { SkinId } from "../game/skins";
import { TrailId } from "../game/trails";
import { RANKED_MIN_GAMES, rateMatch } from "../game/rating";
import { bonusDay, coinsForMatch } from "../game/economy";
import { invalidateLeaderboard } from "./leaderboard";
import { logMatchCoins } from "./coinHistory";
import { bestEffort } from "../utils/bestEffort";

// Writes a finished match: the history record + both players' stats, ratings
// and coins (the leaderboard reads stats + ratings). Retried with backoff so a
// short database blip doesn't lose a result, and idempotent so a retry never
// double-counts:
//   • the Match record has a unique matchId → a repeat insert is a no-op;
//   • each user's stats + rating + coins only change if this matchId isn't
//     already in their appliedMatchIds (kept to the last 20), in the same
//     atomic update.
//
// Ratings: each player is rated against the opponent's rating as the match ended.
// That snapshot is saved in the Match record on the first attempt, and a retry
// reuses it — by then one player may already be updated, and rating against
// their new rating would be wrong. A player's own rating is re-read every attempt
// and only written if it hasn't changed since the read (games count as a
// version), so two results landing at once can't overwrite each other.
// Abandoned matches (both players gone) and Beat the Dev matches aren't counted at all.
//
// Once a player is updated, two history writes follow, outside the retry: their
// rating after (on the Match record) and the coins they got (coin history). They
// retry on their own and never fail the result (utils/bestEffort.ts).

export interface MatchResult {
    matchId: string;
    source: IMatch["source"];
    players: { userId: string; username: string; seat: 1 | 2; archetype: ArchetypeId | null; skin: SkinId | null; trail: TrailId | null }[];
    winnerUserId: string | null; // null = draw
    scores: { p1: number; p2: number };
    rounds: number;
    flicks: number;               // 0 = it ended before anyone flicked
    endReason: IMatch["endReason"];
    startedAt: Date;
    endedAt: Date;
}

// What a player got from the match, for the match-over screen.
export interface MatchRewards {
    userId: string;
    rating: {
        before: number;       // rounded, as shown
        after: number;
        gamesToRank: number;  // rated matches still needed to reach the leaderboard (0 = ranked)
    };
    coins: {
        earned: number;       // bonus included
        bonus: number;        // first win of the day
        balance: number;      // after this match
    };
}

const RETRY_DELAYS_MS = [1_000, 5_000, 15_000];
const APPLIED_IDS_KEPT = 20;

export async function recordMatchResult(result: MatchResult): Promise<MatchRewards[]> {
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

const snapshotOf = (r: IUserRating): IRatingSnapshot => ({ value: r.value, rd: r.rd, vol: r.vol, ratedAt: r.ratedAt });

async function writeResult(r: MatchResult): Promise<MatchRewards[]> {
    // Beat the Dev matches are just for the prize: no rating, stats or coins.
    const rated = r.endReason !== "abandoned" && r.source !== "beatdev";

    // Both players' current ratings (and whether an earlier attempt already counted this match).
    const users = rated
        ? await User.find({ _id: { $in: r.players.map((p) => p.userId) } })
              .select({ rating: 1, appliedMatchIds: 1, bonusDay: 1 })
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
                skin: p.skin,
                trail: p.trail,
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

    // Nobody played it out, or Beat the Dev — keep the record, but leave stats and ratings alone.
    if (!rated) return [];

    const today = bonusDay(r.endedAt);
    const rewards: MatchRewards[] = [];
    for (const p of r.players) {
        const user = current.get(p.userId);
        if (!user || user.appliedMatchIds?.includes(r.matchId)) continue; // account gone, or already counted

        const opponent = r.players.find((o) => o.userId !== p.userId)!;
        const score = r.winnerUserId === null ? 0.5 : r.winnerUserId === p.userId ? 1 : 0;
        const outcome = score === 0.5 ? "draws" : score === 1 ? "wins" : "losses";
        const before = ratingOf(user);
        const after = rateMatch(before, opponentRating.get(opponent.userId)!, score, r.endedAt);
        const coins = coinsForMatch({
            score,
            endReason: r.endReason,
            anyFlicks: r.flicks > 0,
            bonusClaimedToday: user.bonusDay === today,
        });

        const updated = await User.findOneAndUpdate(
            {
                _id: p.userId,
                appliedMatchIds: { $ne: r.matchId },
                // Only if the rating is still the one we just read (games count as a version,
                // which also guards bonusDay: it only changes alongside a rated match).
                ...(user.rating ? { "rating.games": before.games } : { rating: { $exists: false } }),
            },
            {
                $inc: { "stats.played": 1, [`stats.${outcome}`]: 1, coins: coins.earned },
                $set: { rating: after, ...(coins.bonus > 0 ? { bonusDay: today } : {}) },
                $push: { appliedMatchIds: { $each: [r.matchId], $slice: -APPLIED_IDS_KEPT } },
            },
            { returnDocument: "after", projection: { coins: 1 } }
        ).lean();
        if (!updated) throw new Error(`${p.username}'s rating changed while saving`); // retry re-reads it

        void bestEffort(`rating after for ${p.username} in ${r.matchId}`, () =>
            Match.updateOne({ matchId: r.matchId, "players.user": p.userId }, { $set: { "players.$.ratingAfter": snapshotOf(after) } })
        );
        void logMatchCoins(p.userId, r.matchId, coins.earned, coins.bonus, updated.coins);

        rewards.push({
            userId: p.userId,
            rating: {
                before: Math.round(before.value),
                after: Math.round(after.value),
                gamesToRank: Math.max(0, RANKED_MIN_GAMES - after.games),
            },
            coins: { ...coins, balance: updated.coins },
        });
    }

    invalidateLeaderboard();
    return rewards;
}
