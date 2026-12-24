import { Request, Response } from "express";
import { Types } from "mongoose";
import { IMatch, IMatchPlayer, IRatingSnapshot, Match, MatchEndReason } from "../../models/matchSchema";
import { CoinTransaction } from "../../models/coinTransactionSchema";
import { findUserId, pageOf, pageSize, queryBefore, queryString } from "./params";

// Finished matches (the matches collection). Live ones are GET /api/admin/live.

const SOURCES: IMatch["source"][] = ["matchmaking", "challenge", "rematch", "beatdev"];
const END_REASONS: MatchEndReason[] = ["normal", "forfeit", "disconnect", "afk", "abandoned"];

type MatchDoc = IMatch & { _id: Types.ObjectId };

const rounded = (r?: IRatingSnapshot) => (r ? Math.round(r.value) : null);

// win / loss / draw for one player; null when the match was abandoned (not counted).
function resultFor(m: MatchDoc, p: IMatchPlayer): "win" | "loss" | "draw" | null {
    if (m.endReason === "abandoned") return null;
    if (!m.winner) return "draw";
    return m.winner.equals(p.user) ? "win" : "loss";
}

// skin / trail: null = default look / no trail; missing on matches from before they were saved.
function matchRow(m: MatchDoc) {
    const winner = m.winner ? m.players.find((p) => m.winner!.equals(p.user)) : undefined;
    return {
        matchId: m.matchId,
        source: m.source,
        endReason: m.endReason,
        startedAt: m.startedAt,
        endedAt: m.endedAt,
        durationMs: m.endedAt.getTime() - m.startedAt.getTime(),
        rounds: m.rounds,
        scores: m.scores,
        winner: winner ? { userId: winner.user.toString(), username: winner.username } : null,
        players: m.players.map((p) => ({
            userId: p.user.toString(),
            username: p.username,
            seat: p.seat,
            archetype: p.archetype,
            skin: p.skin,
            trail: p.trail,
            result: resultFor(m, p),
            ratingBefore: rounded(p.ratingBefore),
            ratingAfter: rounded(p.ratingAfter),
        })),
    };
}

// GET /api/admin/matches?user=&source=&endReason=&before=&limit=
//   user — id or username: only their matches
// → { matches, nextCursor }   (newest first; pass nextCursor as `before` for older ones)
export const listMatches = async (req: Request, res: Response) => {
    const source = queryString(req, "source") as IMatch["source"] | undefined;
    const endReason = queryString(req, "endReason") as MatchEndReason | undefined;
    const before = queryBefore(req);
    const userRef = queryString(req, "user");
    if ((source && !SOURCES.includes(source)) || (endReason && !END_REASONS.includes(endReason)) || before === null) {
        res.status(400).json({ message: `source: ${SOURCES.join(" | ")}; endReason: ${END_REASONS.join(" | ")}; before: a cursor`, code: "BAD_REQUEST" });
        return;
    }

    const query: Record<string, unknown> = {};
    if (userRef) {
        const userId = await findUserId(userRef);
        if (!userId) {
            res.status(404).json({ message: "No player with that id or username", code: "USER_NOT_FOUND" });
            return;
        }
        query["players.user"] = userId;
    }
    if (source) query.source = source;
    if (endReason) query.endReason = endReason;
    if (before) query._id = { $lt: before };

    const limit = pageSize(req);
    const docs = await Match.find(query).sort({ _id: -1 }).limit(limit + 1).lean<MatchDoc[]>();
    const { items, nextCursor } = pageOf(docs, limit);
    res.json({ matches: items.map(matchRow), nextCursor });
};

// GET /api/admin/matches/:matchId → { match }   (with full ratings and the coins each player got)
export const getMatch = async (req: Request, res: Response) => {
    const matchId = String(req.params.matchId);
    const m = await Match.findOne({ matchId }).lean<MatchDoc>();
    if (!m) {
        res.status(404).json({ message: "No match with that id", code: "MATCH_NOT_FOUND" });
        return;
    }
    const coins = await CoinTransaction.find({ matchId }).select("user amount bonus balance").lean();
    const snapshot = (r?: IRatingSnapshot) => (r ? { value: r.value, rd: r.rd, vol: r.vol } : null);
    const row = matchRow(m);
    res.json({
        match: {
            ...row,
            players: row.players.map((p, i) => {
                const coin = coins.find((c) => c.user.toString() === p.userId);
                return {
                    ...p,
                    ratingBefore: snapshot(m.players[i].ratingBefore),
                    ratingAfter: snapshot(m.players[i].ratingAfter),
                    coins: coin ? { earned: coin.amount, bonus: coin.bonus ?? 0, balance: coin.balance } : null, // null = none (or not recorded)
                };
            }),
        },
    });
};
