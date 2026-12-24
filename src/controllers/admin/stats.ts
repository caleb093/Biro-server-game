import { Request, Response } from "express";
import User, { BANNED } from "../../models/userSchema";
import { Match } from "../../models/matchSchema";
import { CoinTransaction } from "../../models/coinTransactionSchema";
import { ARCHETYPE_IDS } from "../../game/archetypes";
import { SKIN_IDS } from "../../game/skins";
import { TRAIL_IDS } from "../../game/trails";
import { onlineCount, onlineUserIds } from "../../managers/presence";
import { matchManager } from "../../managers/matchManager";
import { matchmaker } from "../../managers/matchmaker";
import { DAY_MS, dayKey, dayOf, idAt, queryInt, startOfDay } from "./params";

// Numbers for the admin dashboard and charts. Days are Nigerian time (WAT, UTC+1):
// "today" starts at midnight WAT. Time ranges are found through the _id index
// (an ObjectId holds its creation time), so none of this needs extra date indexes.

// Matches are saved when they end, but a retried save can land a little later, so
// they're narrowed by _id with a day to spare, then filtered on endedAt exactly.
const endedSince = (start: Date) => ({ _id: { $gte: idAt(new Date(start.getTime() - DAY_MS)) }, endedAt: { $gte: start } });
const createdSince = (start: Date) => ({ _id: { $gte: idAt(start) } });

// Coins earned (match), spent (biro/skin/trail, as a positive number) and changed by
// admins (net), from coin-history rows grouped by type.
function coinFlows(rows: { type: string; amount: number }[]) {
    const flows = { earned: 0, spent: 0, adjusted: 0 };
    for (const r of rows) {
        if (r.type === "match") flows.earned += r.amount;
        else if (r.type === "admin") flows.adjusted += r.amount;
        else flows.spent -= r.amount;
    }
    return flows;
}

// GET /api/admin/dashboard
export const dashboard = async (_req: Request, res: Response) => {
    const now = Date.now();
    const today = startOfDay(now);
    const week = new Date(today.getTime() - 6 * DAY_MS); // today + the 6 days before
    const seenSince = (ms: number) => ({ $or: [{ lastSeenAt: { $gte: new Date(now - ms) } }, { _id: { $in: onlineUserIds() } }] });

    const [total, banned, newToday, new7d, active24h, active7d, matchesToday, matches7d, held, flows] = await Promise.all([
        User.estimatedDocumentCount(),
        User.countDocuments(BANNED),
        User.countDocuments(createdSince(today)),
        User.countDocuments(createdSince(week)),
        User.countDocuments(seenSince(DAY_MS)),
        User.countDocuments(seenSince(7 * DAY_MS)),
        Match.countDocuments(endedSince(today)),
        Match.countDocuments(endedSince(week)),
        User.aggregate<{ coins: number }>([{ $group: { _id: null, coins: { $sum: "$coins" } } }]),
        CoinTransaction.aggregate<{ _id: { today: boolean; type: string }; amount: number }>([
            { $match: createdSince(week) },
            { $group: { _id: { today: { $gte: ["$createdAt", today] }, type: "$type" }, amount: { $sum: "$amount" } } },
        ]),
    ]);

    const rows = flows.map((f) => ({ type: f._id.type, amount: f.amount, today: f._id.today }));
    res.json({
        generatedAt: new Date(now),
        live: {
            online: onlineCount(),
            inMatch: matchManager.activeCount * 2,
            matches: matchManager.activeCount,
            searching: matchmaker.size,
        },
        users: { total, banned, newToday, new7Days: new7d, active24h, active7Days: active7d },
        matches: { today: matchesToday, last7Days: matches7d },
        coins: {
            held: held[0]?.coins ?? 0, // all players' balances added up
            today: coinFlows(rows.filter((r) => r.today)),
            last7Days: coinFlows(rows),
        },
    });
};

// GET /api/admin/stats/daily?days=30   (1–90, today included)
// → { days: [{ day, signups, matches, players, coinsEarned, coinsSpent, coinsAdjusted }] }, oldest first
//   players = different players who played a match that day
export const dailyStats = async (req: Request, res: Response) => {
    const days = queryInt(req, "days", 1, 90, 30);
    const now = Date.now();
    const start = new Date(startOfDay(now).getTime() - (days - 1) * DAY_MS);

    const [signups, matchFacets, coins] = await Promise.all([
        User.aggregate<{ _id: string; n: number }>([
            { $match: createdSince(start) },
            { $group: { _id: dayOf("$createdAt"), n: { $sum: 1 } } },
        ]),
        Match.aggregate<{ matches: { _id: string; n: number }[]; players: { _id: string; n: number }[] }>([
            { $match: endedSince(start) },
            { $project: { day: dayOf("$endedAt"), players: "$players.user" } },
            {
                $facet: {
                    matches: [{ $group: { _id: "$day", n: { $sum: 1 } } }],
                    players: [
                        { $unwind: "$players" },
                        { $group: { _id: { day: "$day", user: "$players" } } },
                        { $group: { _id: "$_id.day", n: { $sum: 1 } } },
                    ],
                },
            },
        ]),
        CoinTransaction.aggregate<{ _id: { day: string; type: string }; amount: number }>([
            { $match: createdSince(start) },
            { $group: { _id: { day: dayOf("$createdAt"), type: "$type" }, amount: { $sum: "$amount" } } },
        ]),
    ]);

    const count = (rows: { _id: string; n: number }[]) => new Map(rows.map((r) => [r._id, r.n]));
    const signupsBy = count(signups);
    const matchesBy = count(matchFacets[0]?.matches ?? []);
    const playersBy = count(matchFacets[0]?.players ?? []);

    const series = [];
    for (let i = 0; i < days; i++) {
        const day = dayKey(new Date(start.getTime() + i * DAY_MS));
        const flows = coinFlows(coins.filter((c) => c._id.day === day).map((c) => ({ type: c._id.type, amount: c.amount })));
        series.push({
            day,
            signups: signupsBy.get(day) ?? 0,
            matches: matchesBy.get(day) ?? 0,
            players: playersBy.get(day) ?? 0,
            coinsEarned: flows.earned,
            coinsSpent: flows.spent,
            coinsAdjusted: flows.adjusted,
        });
    }
    res.json({ days: series });
};

// GET /api/admin/stats/loadouts?days=30   (1–365; 0 = all time)
// Which biros, skins and trails get played, and how each biro does — for balancing.
// Abandoned and Beat the Dev matches are left out. A forfeit or disconnect counts as a win/loss.
// → { matches, biros: [{ id, picks, pickRate, wins, losses, draws, winRate }],
//     skins: [{ id, picks }], trails: [{ id, picks }], looksRecorded }
//   pickRate = share of player-matches with a biro; winRate = wins / picks (null if never picked).
//   looksRecorded = player-matches with skin/trail saved (older matches lack them).
export const loadoutStats = async (req: Request, res: Response) => {
    const days = queryInt(req, "days", 0, 365, 30);
    // Beat the Dev is left out: the Dev's own picks would show up in every one of those matches.
    const match: Record<string, unknown> = { endReason: { $ne: "abandoned" }, source: { $ne: "beatdev" } };
    if (days > 0) Object.assign(match, endedSince(new Date(startOfDay(Date.now()).getTime() - (days - 1) * DAY_MS)));

    type Group = { _id: string | null; picks: number; wins?: number; draws?: number };
    const [facets] = await Match.aggregate<{
        totals: { entries: number; looksRecorded: number }[];
        biros: Group[];
        skins: Group[];
        trails: Group[];
    }>([
        { $match: match },
        { $unwind: "$players" },
        {
            $facet: {
                totals: [
                    {
                        $group: {
                            _id: null,
                            entries: { $sum: 1 }, // two per match
                            looksRecorded: { $sum: { $cond: [{ $eq: [{ $type: "$players.skin" }, "missing"] }, 0, 1] } },
                        },
                    },
                ],
                biros: [
                    {
                        $group: {
                            _id: "$players.archetype",
                            picks: { $sum: 1 },
                            wins: { $sum: { $cond: [{ $eq: ["$players.user", "$winner"] }, 1, 0] } },
                            draws: { $sum: { $cond: [{ $eq: ["$winner", null] }, 1, 0] } },
                        },
                    },
                ],
                skins: [{ $match: { "players.skin": { $type: "string" } } }, { $group: { _id: "$players.skin", picks: { $sum: 1 } } }],
                trails: [{ $match: { "players.trail": { $type: "string" } } }, { $group: { _id: "$players.trail", picks: { $sum: 1 } } }],
            },
        },
    ]);

    const totals = facets?.totals[0] ?? { entries: 0, looksRecorded: 0 };
    const byId = (groups: Group[] = []) => new Map(groups.map((g) => [g._id, g]));
    const biros = byId(facets?.biros);
    const skins = byId(facets?.skins);
    const trails = byId(facets?.trails);
    const share = (n: number, of: number) => (of > 0 ? Math.round((n / of) * 1000) / 1000 : null);
    // Player-matches with a biro (a match forfeited during biro selection has none).
    const withBiro = ARCHETYPE_IDS.reduce((sum, id) => sum + (biros.get(id)?.picks ?? 0), 0);

    res.json({
        days: days || null,
        matches: totals.entries / 2,
        biros: ARCHETYPE_IDS.map((id) => {
            const g = biros.get(id);
            const picks = g?.picks ?? 0;
            const wins = g?.wins ?? 0;
            const draws = g?.draws ?? 0;
            return { id, picks, pickRate: share(picks, withBiro), wins, losses: picks - wins - draws, draws, winRate: share(wins, picks) };
        }),
        skins: SKIN_IDS.map((id) => ({ id, picks: skins.get(id)?.picks ?? 0 })),
        trails: TRAIL_IDS.map((id) => ({ id, picks: trails.get(id)?.picks ?? 0 })),
        looksRecorded: totals.looksRecorded,
    });
};
