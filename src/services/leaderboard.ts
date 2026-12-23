import User, { IUser, IUserStats, LEADERBOARD_SORT, RANKED, ratingOf } from "../models/userSchema";
import { RANKED_MIN_GAMES } from "../game/rating";

// Leaderboard ranked by Glicko-2 rating (game/rating.ts).
//
// Only players past their first RANKED_MIN_GAMES rated matches are on it: a
// rating that new is still a rough guess (one lucky win puts a new player at
// ~1660), so it would crowd out players whose ratings are established.
//
// Speed: ratings live on the user document (updated when a match result is
// recorded), and the board is read through a partial index, so a page is an
// index walk, not an aggregation over match history. The hot top pages are
// additionally served from a small in-memory cache.
//
// Ranking is "competition" style: players with exactly equal ratings share a
// rank (1, 2, 2, 4) — rare, since ratings aren't whole numbers.

export interface LeaderboardEntry {
    rank: number;
    userId: string;
    username: string;
    rating: number;       // rounded
    wins: number;
    losses: number;
    draws: number;
    played: number;
}

export interface LeaderboardPage {
    entries: LeaderboardEntry[];
    total: number;        // players on the board (≥ RANKED_MIN_GAMES rated matches)
    limit: number;
    offset: number;
    generatedAt: string;  // when this page was read from the database
}

// Banned players are left off. That condition isn't in the index, so counts read
// the ranked players' documents instead of only the index; fine for thousands of
// ranked players (and the top pages are cached).
const ON_BOARD = { ...RANKED, ban: null };

// Number of ranked players with a strictly higher rating. Uses the leaderboard index.
const countAhead = (rating: number) => User.countDocuments({ ...ON_BOARD, "rating.value": { $gt: rating } });

async function fetchPage(limit: number, offset: number): Promise<LeaderboardPage> {
    const [users, total] = await Promise.all([
        User.find(ON_BOARD).sort(LEADERBOARD_SORT).skip(offset).limit(limit).select("username stats rating").lean(),
        User.countDocuments(ON_BOARD),
    ]);

    const entries: LeaderboardEntry[] = [];
    if (users.length > 0) {
        // The first row may tie with rows on the previous page, so its rank
        // comes from a count; after that, a change in rating means everyone
        // listed before is strictly ahead → rank = position.
        let rank = offset === 0 ? 1 : 1 + (await countAhead(users[0].rating.value));
        users.forEach((u, i) => {
            if (i > 0 && u.rating.value !== users[i - 1].rating.value) rank = offset + i + 1;
            entries.push({
                rank,
                userId: u._id.toString(),
                username: u.username,
                rating: Math.round(u.rating.value),
                ...pickStats(u.stats),
            });
        });
    }

    return { entries, total, limit, offset, generatedAt: new Date().toISOString() };
}

const pickStats = (s: IUserStats) => ({ wins: s.wins, losses: s.losses, draws: s.draws, played: s.played });

// ── Cache ───────────────────────────────────────────────────────────────────
// Pages near the top are what everyone opens, so they are cached briefly.
//   • No new results since the read → valid for FRESH_MS.
//   • A result was recorded since     → valid for only AFTER_CHANGE_MS, so a
//     player sees their win within a couple of seconds, while a burst of
//     finishing matches still costs at most one read per page per window.
// Concurrent requests for the same page share one in-flight query, and if a
// refresh fails (database blip) the previous page is served instead of an error.

const FRESH_MS = 30_000;
const AFTER_CHANGE_MS = 2_000;
const CACHE_MAX_DEPTH = 200;   // only pages within the top 200 are cached
const CACHE_MAX_ENTRIES = 50;  // bound memory against odd limit/offset combinations

let resultsVersion = 0;
const cache = new Map<string, { page: Promise<LeaderboardPage>; fetchedAt: number; version: number }>();

/** Call after stats change (a match result was recorded). */
export function invalidateLeaderboard() {
    resultsVersion++;
}

export function getLeaderboardPage(limit: number, offset: number): Promise<LeaderboardPage> {
    if (offset + limit > CACHE_MAX_DEPTH) return fetchPage(limit, offset);

    const key = `${limit}:${offset}`;
    const now = Date.now();
    const previous = cache.get(key);
    if (previous) {
        const maxAge = previous.version === resultsVersion ? FRESH_MS : AFTER_CHANGE_MS;
        if (now - previous.fetchedAt < maxAge) return previous.page;
    }

    const entry = {
        page: fetchPage(limit, offset).catch((err) => {
            if (previous) {
                console.warn("[leaderboard] refresh failed, serving the previous page:", err?.message);
                return previous.page;
            }
            throw err;
        }),
        fetchedAt: now,
        version: resultsVersion,
    };

    cache.delete(key); // re-insert so Map order = least recently refreshed first
    cache.set(key, entry);
    if (cache.size > CACHE_MAX_ENTRIES) cache.delete(cache.keys().next().value!);
    // Never keep a failed read around.
    entry.page.catch(() => {
        if (cache.get(key) === entry) cache.delete(key);
    });

    return entry.page;
}

// ── A single player's position ──────────────────────────────────────────────

export interface PlayerStanding extends ReturnType<typeof pickStats> {
    rank: number | null;  // null = still provisional (not on the board yet)
    total: number;
    rating: number;       // rounded; provisional while gamesToRank > 0
    ratedGames: number;
    gamesToRank: number;  // rated matches still needed to reach the board (0 = ranked)
}

export async function getPlayerStanding(user: Pick<IUser, "stats"> & { rating?: IUser["rating"] }): Promise<PlayerStanding> {
    const rating = ratingOf(user);
    const ranked = rating.games >= RANKED_MIN_GAMES;
    const [total, ahead] = await Promise.all([
        User.countDocuments(ON_BOARD),
        ranked ? countAhead(rating.value) : Promise.resolve(null),
    ]);
    return {
        rank: ahead === null ? null : ahead + 1,
        total,
        rating: Math.round(rating.value),
        ratedGames: rating.games,
        gamesToRank: Math.max(0, RANKED_MIN_GAMES - rating.games),
        ...pickStats(user.stats),
    };
}
