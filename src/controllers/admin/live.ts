import { Request, Response } from "express";
import User, { ratingOf } from "../../models/userSchema";
import { onlineUserIds } from "../../managers/presence";
import { matchManager } from "../../managers/matchManager";
import { matchmaker } from "../../managers/matchmaker";
import { rematches } from "../../managers/rematches";
import { challengeHolds } from "../../managers/challengeHolds";

// What's happening right now, straight from memory (plus usernames for who's
// online). Meant to be polled every few seconds by the admin site.

const ONLINE_LIST_MAX = 500; // `online.count` is always exact; the list stops here

// GET /api/admin/live
// → { serverTime, online: { count, players }, matches, queue: { searching, loading },
//     rematchOffers, challengeHolds }
//   Times are server epoch ms; serverTime lets the site work out countdowns.
export const live = async (_req: Request, res: Response) => {
    const ids = onlineUserIds();
    const users = await User.find({ _id: { $in: ids.slice(0, ONLINE_LIST_MAX) } }).select("username rating").lean();
    const players = users
        .map((u) => {
            const id = u._id.toString();
            return {
                userId: id,
                username: u.username,
                rating: Math.round(ratingOf(u).value),
                inMatch: matchManager.isInMatch(id),
                searching: matchmaker.isQueued(id),
            };
        })
        .sort((a, b) => a.username.localeCompare(b.username));

    res.json({
        serverTime: Date.now(),
        online: { count: ids.length, players },
        matches: matchManager.adminList(),
        queue: matchmaker.adminList(),
        rematchOffers: rematches.adminList(),
        challengeHolds: challengeHolds.adminList(),
    });
};
