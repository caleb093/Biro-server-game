import { Request, Response } from "express";
import { Types } from "mongoose";
import User, { BANNED, IUser, ratingOf } from "../../models/userSchema";
import { RANKED_MIN_GAMES } from "../../game/rating";
import { getPlayerStanding } from "../../services/leaderboard";
import { banUser, changeCoins, MAX_COIN_CHANGE, unbanUser } from "../../services/moderation";
import { logAdminAction } from "../../services/adminLog";
import { isOnline, onlineUserIds } from "../../managers/presence";
import { matchManager } from "../../managers/matchManager";
import { matchmaker } from "../../managers/matchmaker";
import { adminEmailsFor, findUserId, isObjectId, queryInt, queryString } from "./params";
import { beatDevProfile } from "./beatDev";

type UserLike = Pick<IUser, "username" | "stats" | "coins" | "createdAt" | "lastSeenAt" | "ban"> & {
    _id: Types.ObjectId;
    rating?: Partial<IUser["rating"]> | null;
};

// One row of the users table.
function userRow(u: UserLike) {
    const id = u._id.toString();
    const rating = ratingOf(u);
    return {
        id,
        username: u.username,
        banned: !!u.ban,
        rating: Math.round(rating.value),
        ratedGames: rating.games,
        ranked: rating.games >= RANKED_MIN_GAMES,
        stats: { played: u.stats?.played ?? 0, wins: u.stats?.wins ?? 0, losses: u.stats?.losses ?? 0, draws: u.stats?.draws ?? 0 },
        coins: u.coins ?? 0,
        createdAt: u.createdAt,
        lastSeenAt: u.lastSeenAt ?? null,
        online: isOnline(id),
        inMatch: matchManager.isInMatch(id),
        searching: matchmaker.isQueued(id),
    };
}

const ROW_FIELDS = "username stats rating coins createdAt lastSeenAt ban";

const SORTS = {
    new: { _id: -1 },                         // newest accounts first
    lastSeen: { lastSeenAt: -1, _id: -1 },    // most recently around first
    rating: { "rating.value": -1, _id: 1 },
    coins: { coins: -1, _id: 1 },
} as const;
type SortKey = keyof typeof SORTS;

const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// GET /api/admin/users?q=&filter=&sort=&page=&limit=
//   q       — an id, an exact email, or the start of a username
//   filter  — banned | online
//   sort    — new (default) | lastSeen | rating | coins
// → { users, total, page, limit }
export const listUsers = async (req: Request, res: Response) => {
    const q = queryString(req, "q");
    const filter = queryString(req, "filter");
    const sortKey = (queryString(req, "sort") ?? "new") as SortKey;
    if (!(sortKey in SORTS)) {
        res.status(400).json({ message: "sort must be new, lastSeen, rating or coins", code: "BAD_REQUEST" });
        return;
    }
    const page = queryInt(req, "page", 1, 10_000, 1);
    const limit = queryInt(req, "limit", 1, 100, 50);

    const conditions: Record<string, unknown>[] = [];
    if (q) {
        conditions.push(
            isObjectId(q) ? { _id: q }
            : q.includes("@") ? { email: q.toLowerCase() }
            : { usernameLower: { $regex: `^${escapeRegex(q.toLowerCase())}` } } // anchored: uses the username index
        );
    }
    if (filter === "banned") conditions.push(BANNED);
    else if (filter === "online") conditions.push({ _id: { $in: onlineUserIds() } });
    else if (filter !== undefined) {
        res.status(400).json({ message: "filter must be banned or online", code: "BAD_REQUEST" });
        return;
    }
    const query = conditions.length === 0 ? {} : conditions.length === 1 ? conditions[0] : { $and: conditions };

    const [users, total] = await Promise.all([
        User.find(query).sort(SORTS[sortKey]).skip((page - 1) * limit).limit(limit).select(ROW_FIELDS).lean(),
        User.countDocuments(query),
    ]);
    res.json({ users: users.map(userRow), total, page, limit });
};

// Everything about one player, for their profile page.
async function userProfile(userId: Types.ObjectId | string) {
    const u = await User.findById(userId).select(`${ROW_FIELDS} +email ownedBiros ownedSkins ownedTrails bonusDay updatedAt`).lean();
    if (!u) return null;
    const rating = ratingOf(u);
    const [standing, emails, btd] = await Promise.all([
        u.ban ? null : getPlayerStanding(u),
        adminEmailsFor([u.ban?.by]),
        beatDevProfile(u._id.toString()),
    ]);
    const id = u._id.toString();
    return {
        ...userRow(u),
        email: u.email ?? null,
        ratingDetail: { value: rating.value, rd: rating.rd, vol: rating.vol, games: rating.games, ratedAt: rating.ratedAt },
        rank: standing?.rank ?? null, // null = not on the leaderboard (still provisional, or banned)
        gamesToRank: Math.max(0, RANKED_MIN_GAMES - rating.games),
        ownedBiros: u.ownedBiros ?? [],
        ownedSkins: u.ownedSkins ?? [],
        ownedTrails: u.ownedTrails ?? [],
        bonusDay: u.bonusDay ?? null,
        ban: u.ban ? { at: u.ban.at, reason: u.ban.reason, by: { id: u.ban.by.toString(), email: emails.get(u.ban.by.toString()) ?? null } } : null,
        liveMatchId: matchManager.getMatchForUser(id)?.id ?? null,
        ...btd, // payoutAccount, beatDevEligible
        updatedAt: u.updatedAt,
    };
}

// Resolve :ref (id or username), or answer 404.
async function targetOf(req: Request, res: Response) {
    const id = await findUserId(String(req.params.ref));
    if (!id) res.status(404).json({ message: "No player with that id or username", code: "USER_NOT_FOUND" });
    return id;
}

// GET /api/admin/users/:ref → { user }   (:ref = id or username)
export const getUser = async (req: Request, res: Response) => {
    const id = await targetOf(req, res);
    if (!id) return;
    const user = await userProfile(id);
    if (!user) {
        res.status(404).json({ message: "No player with that id or username", code: "USER_NOT_FOUND" });
        return;
    }
    res.json({ user });
};

// A reason / note from the body: 3–200 characters.
function readText(req: Request, field: string): string | null {
    const v = (req.body ?? {})[field];
    if (typeof v !== "string") return null;
    const t = v.trim();
    return t.length >= 3 && t.length <= 200 ? t : null;
}

// POST /api/admin/users/:ref/ban  { reason } → { user, forfeitedMatchId }
export const ban = async (req: Request, res: Response) => {
    const reason = readText(req, "reason");
    if (!reason) {
        res.status(400).json({ message: "Give a reason (3–200 characters)", code: "BAD_REQUEST" });
        return;
    }
    const id = await targetOf(req, res);
    if (!id) return;
    const target = await User.findById(id).select("username").lean();

    const result = await banUser(id.toString(), reason, req.admin!._id.toString());
    if (!result.ok) {
        const status = result.error === "ALREADY_BANNED" ? 409 : 404;
        res.status(status).json({ message: result.error === "ALREADY_BANNED" ? "Already banned" : "No such player", code: result.error });
        return;
    }
    await logAdminAction(req, "ban", { id: id.toString(), username: target!.username }, { reason, forfeitedMatchId: result.forfeitedMatchId });
    console.log(`[admin] ${req.admin!.email} banned ${target!.username}: ${reason}`);
    res.json({ user: await userProfile(id), forfeitedMatchId: result.forfeitedMatchId });
};

// POST /api/admin/users/:ref/unban  { reason? } → { user }
export const unban = async (req: Request, res: Response) => {
    const id = await targetOf(req, res);
    if (!id) return;
    const result = await unbanUser(id.toString());
    if (!result.ok) {
        const status = result.error === "NOT_BANNED" ? 409 : 404;
        res.status(status).json({ message: result.error === "NOT_BANNED" ? "Not banned" : "No such player", code: result.error });
        return;
    }
    const user = await userProfile(id);
    const reason = readText(req, "reason");
    await logAdminAction(req, "unban", { id: id.toString(), username: user?.username ?? "?" }, reason ? { reason } : undefined);
    console.log(`[admin] ${req.admin!.email} unbanned ${user?.username}`);
    res.json({ user });
};

// POST /api/admin/users/:ref/coins  { amount, note } → { coins }
//   amount: whole number, + adds, − takes (never below 0); at most 100,000 either way.
export const adjustCoins = async (req: Request, res: Response) => {
    const amount = (req.body ?? {}).amount;
    const note = readText(req, "note");
    if (!Number.isInteger(amount) || amount === 0 || Math.abs(amount) > MAX_COIN_CHANGE) {
        res.status(400).json({ message: `amount must be a whole number between -${MAX_COIN_CHANGE} and ${MAX_COIN_CHANGE}, not 0`, code: "BAD_REQUEST" });
        return;
    }
    if (!note) {
        res.status(400).json({ message: "Give a note saying why (3–200 characters)", code: "BAD_REQUEST" });
        return;
    }
    const id = await targetOf(req, res);
    if (!id) return;

    const result = await changeCoins(id.toString(), amount, req.admin!._id.toString(), note);
    if (!result.ok) {
        if (result.error === "NOT_ENOUGH_COINS") {
            res.status(400).json({ message: `They only have ${result.coins} coins`, code: result.error, coins: result.coins });
        } else {
            res.status(404).json({ message: "No such player", code: result.error });
        }
        return;
    }
    const target = await User.findById(id).select("username").lean();
    await logAdminAction(req, "coins", { id: id.toString(), username: target?.username ?? "?" }, { amount, balance: result.balance, note });
    console.log(`[admin] ${req.admin!.email} changed ${target?.username}'s coins by ${amount} (${note})`);
    res.json({ coins: result.balance });
};
