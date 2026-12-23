import User, { ratingOf } from "../models/userSchema";
import { NEW_PLAYER_RATING } from "../game/rating";
import { matchManager, PlayerIdentity, Result } from "./matchManager";

// In-memory "quick match" queue, paired by rating.
//
// Two searching players can be paired when their ratings are within the search
// range. The range starts narrow and widens the longer someone waits, so you get
// a close match when one is around, and anyone after SEARCH_RANGES' last step
// rather than waiting forever. Of two players, the one who has waited longer
// decides the range: they've already widened their search, so a newcomer can
// join them.
//
// Who gets paired: oldest searcher first, each with the closest rating in range.
// That runs whenever someone joins, and every SWEEP_EVERY_MS while 2+ players
// are waiting (ranges widen with time, not only when someone joins).
//
// Pairing itself is fully synchronous (no awaits between the checks and
// createMatch), so two players can never be paired with the same opponent. The
// only await is reading the joining player's rating, before they enter the queue.

// How far apart two ratings may be, by how long the longer-waiting player has searched.
const SEARCH_RANGES: { afterMs: number; range: number }[] = [
    { afterMs: 0, range: 200 },
    { afterMs: 5_000, range: 400 },
    { afterMs: 10_000, range: Infinity }, // anyone
    // { afterMs: 15_000, range: Infinity }, // anyone
];
const SWEEP_EVERY_MS = 1_000;

function searchRange(waitedMs: number): number {
    let range = SEARCH_RANGES[0].range;
    for (const step of SEARCH_RANGES) if (waitedMs >= step.afterMs) range = step.range;
    return range;
}

interface Searcher extends PlayerIdentity {
    rating: number;
    queuedAt: number;
}

class Matchmaker {
    // Map keeps insertion order → oldest searcher first.
    private queue = new Map<string, Searcher>();
    // Asked to search, rating still loading. Cancelling clears it, so the search is dropped.
    private loading = new Set<string>();
    private sweepTimer: NodeJS.Timeout | null = null;

    async join(user: PlayerIdentity): Promise<Result<{ searching: boolean; matchId?: string }>> {
        if (matchManager.isInMatch(user.userId)) return { ok: false, error: "ALREADY_IN_MATCH" };
        if (this.isQueued(user.userId)) return { ok: true, searching: true };

        this.loading.add(user.userId);
        const rating = await this.ratingFor(user.userId);
        // Cancelled, went offline or was pulled into a challenge meanwhile.
        if (!this.loading.delete(user.userId)) return { ok: true, searching: false };
        if (matchManager.isInMatch(user.userId)) return { ok: false, error: "ALREADY_IN_MATCH" };

        this.queue.set(user.userId, { ...user, rating, queuedAt: Date.now() });
        this.pairUp();

        const match = matchManager.getMatchForUser(user.userId);
        return match ? { ok: true, searching: false, matchId: match.id } : { ok: true, searching: true };
    }

    leave(userId: string): boolean {
        const queued = this.queue.delete(userId);
        const loading = this.loading.delete(userId);
        this.updateSweep();
        return queued || loading;
    }

    isQueued(userId: string): boolean {
        return this.queue.has(userId) || this.loading.has(userId);
    }

    get size(): number {
        return this.queue.size + this.loading.size;
    }

    // Who's searching, longest wait first, for the admin site. Read-only.
    adminList(now = Date.now()) {
        return {
            searching: [...this.queue.values()].map((s) => ({
                userId: s.userId,
                username: s.username,
                rating: Math.round(s.rating),
                waitedMs: now - s.queuedAt,
                range: searchRange(now - s.queuedAt), // Infinity → null in JSON = anyone
            })),
            loading: this.loading.size, // asked to search, rating still being read
        };
    }

    private async ratingFor(userId: string): Promise<number> {
        try {
            const user = await User.findById(userId).select({ rating: 1 }).lean();
            return ratingOf(user ?? {}).value;
        } catch (err: any) {
            // Still let them play: pair them as a new player rather than not at all.
            console.warn(`[matchmaker] couldn't read ${userId}'s rating, using ${NEW_PLAYER_RATING.value}: ${err?.message}`);
            return NEW_PLAYER_RATING.value;
        }
    }

    // Pair everyone who can be paired right now.
    private pairUp() {
        const now = Date.now();

        for (const [id] of this.queue) {
            // Defensive: they may have entered a match some other way meanwhile.
            if (matchManager.isInMatch(id)) this.queue.delete(id);
        }

        for (const a of [...this.queue.values()]) {
            if (!this.queue.has(a.userId)) continue; // already paired in this pass

            let best: Searcher | null = null;
            let bestGap = Infinity;
            for (const b of this.queue.values()) {
                if (b.userId === a.userId) continue;
                const gap = Math.abs(a.rating - b.rating);
                const range = Math.max(searchRange(now - a.queuedAt), searchRange(now - b.queuedAt));
                if (gap <= range && gap < bestGap) {
                    best = b;
                    bestGap = gap;
                }
            }
            if (!best) continue;

            this.queue.delete(a.userId);
            this.queue.delete(best.userId);
            try {
                matchManager.createMatch(a, best, { source: "matchmaking" });
            } catch (err) {
                console.error(`[matchmaker] couldn't create a match for ${a.username} vs ${best.username}:`, err);
            }
        }

        this.updateSweep();
    }

    // Keep re-checking once a second while 2+ players wait (their ranges keep widening).
    private updateSweep() {
        const needed = this.queue.size >= 2;
        if (needed && !this.sweepTimer) {
            this.sweepTimer = setInterval(() => this.pairUp(), SWEEP_EVERY_MS);
        } else if (!needed && this.sweepTimer) {
            clearInterval(this.sweepTimer);
            this.sweepTimer = null;
        }
    }
}

export const matchmaker = new Matchmaker();
