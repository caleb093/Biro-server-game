import { Request, Response } from "express";
import { Types } from "mongoose";
import User from "../../models/userSchema";
import { BEAT_DEV_RESULTS, BeatDevPlay, BeatDevResult, IBeatDevPlay } from "../../models/beatDevSchema";
import { beatDev, MAX_PRIZE, MAX_SLOTS, usedGoQuery } from "../../managers/beatDev";
import { logAdminAction } from "../../services/adminLog";
import { adminEmailsFor, findUserId, isObjectId, pageOf, pageSize, queryBefore, queryString } from "./params";

// Beat the Dev on the admin site: switch it on and off, pick the Dev's account,
// look after the queue, reset who may play again, and mark prizes paid.
// Reference: docs/admin-api.md, docs/beat-the-dev.md.

const ERRORS: Record<string, { status: number; message: string }> = {
    ALREADY_ON: { status: 409, message: "Beat the Dev is already on" },
    NOT_ON: { status: 409, message: "Beat the Dev is off" },
    NOT_LIVE: { status: 409, message: "Beat the Dev isn't taking players" },
    NO_DEV_ACCOUNT: { status: 409, message: "Pick the Dev's game account first" },
    DEV_BUSY: { status: 409, message: "The Dev is calling or playing someone — wait for that to finish" },
    NOT_IN_QUEUE: { status: 404, message: "They're not in the queue" },
    ALREADY_IN_MATCH: { status: 409, message: "They're playing the Dev right now" },
};

function sendError(res: Response, code: string) {
    const e = ERRORS[code] ?? { status: 400, message: code };
    res.status(e.status).json({ message: e.message, code });
}

const badRequest = (res: Response, message: string) => res.status(400).json({ message, code: "BAD_REQUEST" });

async function pendingPayouts() {
    const [row] = await BeatDevPlay.aggregate<{ count: number; amount: number }>([
        { $match: { result: "win", "payout.status": "pending" } },
        { $group: { _id: null, count: { $sum: 1 }, amount: { $sum: "$payout.amount" } } },
    ]);
    return { count: row?.count ?? 0, amount: row?.amount ?? 0 };
}

async function statusBody() {
    return { beatDev: { ...beatDev.adminView(), pendingPayouts: await pendingPayouts() } };
}

// GET /api/admin/beatdev → { beatDev }
export const getBeatDev = async (_req: Request, res: Response) => {
    res.json(await statusBody());
};

// { slots, prize } from the body, or null after answering 400.
function readSettings(req: Request, res: Response): { slots: number; prize: number } | null {
    const { slots, prize } = req.body ?? {};
    if (!Number.isInteger(slots) || slots < 1 || slots > MAX_SLOTS) {
        badRequest(res, `slots must be a whole number from 1 to ${MAX_SLOTS}`);
        return null;
    }
    if (!Number.isInteger(prize) || prize < 1 || prize > MAX_PRIZE) {
        badRequest(res, `prize must be a whole number of naira from 1 to ${MAX_PRIZE}`);
        return null;
    }
    return { slots, prize };
}

// POST /api/admin/beatdev/start  { slots, prize } → { beatDev }
export const startBeatDev = async (req: Request, res: Response) => {
    const s = readSettings(req, res);
    if (!s) return;
    const r = await beatDev.start(s.slots, s.prize);
    if (!r.ok) return sendError(res, r.error);
    await logAdminAction(req, "beatdev_on", undefined, s);
    res.json(await statusBody());
};

// POST /api/admin/beatdev/reopen  { slots, prize } → { beatDev }   (a new batch)
export const reopenBeatDev = async (req: Request, res: Response) => {
    const s = readSettings(req, res);
    if (!s) return;
    const r = await beatDev.reopen(s.slots, s.prize);
    if (!r.ok) return sendError(res, r.error);
    await logAdminAction(req, "beatdev_reopen", undefined, s);
    res.json(await statusBody());
};

// POST /api/admin/beatdev/close → { beatDev }   (no new players; the queue still plays)
export const closeBeatDev = async (req: Request, res: Response) => {
    const waiting = beatDev.adminView().queue.length;
    const r = await beatDev.close();
    if (!r.ok) return sendError(res, r.error);
    await logAdminAction(req, "beatdev_close", undefined, { waiting });
    res.json(await statusBody());
};

// POST /api/admin/beatdev/end → { beatDev, removed }   (off now; the queue is sent away)
export const endBeatDev = async (req: Request, res: Response) => {
    const r = await beatDev.end();
    if (!r.ok) return sendError(res, r.error);
    await logAdminAction(req, "beatdev_off", undefined, { removed: r.removed });
    res.json({ ...(await statusBody()), removed: r.removed });
};

// POST /api/admin/beatdev/dev  { user } (id or username) → { beatDev }
export const setDevAccount = async (req: Request, res: Response) => {
    const ref = (req.body ?? {}).user;
    if (typeof ref !== "string" || !ref.trim() || ref.length > 40) return badRequest(res, "user: the Dev's player id or username");
    const id = await findUserId(ref.trim());
    const user = id ? await User.findById(id).select("username ban").lean() : null;
    if (!user) {
        res.status(404).json({ message: "No player with that id or username", code: "USER_NOT_FOUND" });
        return;
    }
    if (user.ban) {
        res.status(409).json({ message: "That account is banned", code: "BANNED" });
        return;
    }
    const r = await beatDev.setDev({ userId: user._id.toString(), username: user.username });
    if (!r.ok) return sendError(res, r.error);
    await logAdminAction(req, "beatdev_dev", { id: user._id.toString(), username: user.username });
    res.json(await statusBody());
};

// DELETE /api/admin/beatdev/queue/:userId → { beatDev }   (their slot frees up; their go is kept)
export const removeFromQueue = async (req: Request, res: Response) => {
    const userId = String(req.params.userId);
    const entry = beatDev.adminView().queue.find((e) => e.userId === userId);
    const r = beatDev.removeFromQueue(userId);
    if (!r.ok) return sendError(res, r.error);
    await logAdminAction(req, "beatdev_remove", { id: userId, username: entry?.username ?? "?" });
    res.json(await statusBody());
};

// POST /api/admin/beatdev/reset  { user? } → { reset }
// Lets players have another go: everyone, or one player (id or username). A match
// being played still counts.
export const resetGoes = async (req: Request, res: Response) => {
    const ref = (req.body ?? {}).user;
    let target: { id: string; username: string } | undefined;
    if (ref !== undefined && ref !== null && ref !== "") {
        if (typeof ref !== "string" || ref.length > 40) return badRequest(res, "user: a player id or username, or leave it out for everyone");
        const id = await findUserId(ref.trim());
        const user = id ? await User.findById(id).select("username").lean() : null;
        if (!user) {
            res.status(404).json({ message: "No player with that id or username", code: "USER_NOT_FOUND" });
            return;
        }
        target = { id: user._id.toString(), username: user.username };
    }
    const filter: Record<string, unknown> = { counts: true, result: { $ne: "playing" } };
    if (target) filter.user = target.id;
    const r = await BeatDevPlay.updateMany(filter, { $set: { counts: false, resetAt: new Date() } });
    await logAdminAction(req, "beatdev_reset", target, { reset: r.modifiedCount, everyone: !target });
    console.log(`[admin] ${req.admin!.email} reset Beat the Dev goes for ${target?.username ?? "everyone"} (${r.modifiedCount})`);
    res.json({ reset: r.modifiedCount });
};

type PlayLike = IBeatDevPlay & { _id: Types.ObjectId };

async function playViews(plays: PlayLike[]) {
    const emails = await adminEmailsFor(plays.map((p) => p.payout?.paidBy));
    return plays.map((p) => ({
        id: p._id.toString(),
        user: { id: p.user.toString(), username: p.username },
        bank: p.bank,
        prize: p.prize,
        matchId: p.matchId,
        result: p.result,
        endReason: p.endReason,
        scores: p.scores,
        counts: p.counts,
        resetAt: p.resetAt,
        payout: p.payout
            ? {
                  amount: p.payout.amount,
                  status: p.payout.status,
                  reference: p.payout.reference,
                  paidAt: p.payout.paidAt,
                  paidBy: p.payout.paidBy ? { id: p.payout.paidBy.toString(), email: emails.get(p.payout.paidBy.toString()) ?? null } : null,
              }
            : null,
        startedAt: p.startedAt,
        endedAt: p.endedAt,
    }));
}

// GET /api/admin/beatdev/plays?user=&result=&payout=&before=&limit=
//   result — playing | win | loss | draw | void · payout — pending | paid (wins only)
// → { plays, nextCursor }, newest first
export const listPlays = async (req: Request, res: Response) => {
    const userRef = queryString(req, "user");
    const result = queryString(req, "result") as BeatDevResult | undefined;
    const payout = queryString(req, "payout");
    const before = queryBefore(req);
    if ((result && !BEAT_DEV_RESULTS.includes(result)) || (payout && payout !== "pending" && payout !== "paid") || before === null) {
        return badRequest(res, `result: ${BEAT_DEV_RESULTS.join(" | ")}; payout: pending | paid; before: a cursor`);
    }
    const query: Record<string, unknown> = {};
    if (userRef) {
        const id = await findUserId(userRef);
        if (!id) {
            res.json({ plays: [], nextCursor: null });
            return;
        }
        query.user = id;
    }
    if (result) query.result = result;
    if (payout) Object.assign(query, { result: "win", "payout.status": payout });
    if (before) query._id = { $lt: before };

    const limit = pageSize(req);
    const docs = await BeatDevPlay.find(query).sort({ _id: -1 }).limit(limit + 1).lean();
    const { items, nextCursor } = pageOf(docs, limit);
    res.json({ plays: await playViews(items), nextCursor });
};

// POST /api/admin/beatdev/plays/:id/paid  { reference } → { play }
// After sending the prize by bank transfer. The player sees "Paid".
export const markPaid = async (req: Request, res: Response) => {
    const id = String(req.params.id);
    const ref = (req.body ?? {}).reference;
    const reference = typeof ref === "string" ? ref.trim() : "";
    if (!isObjectId(id)) return badRequest(res, "id: a play id");
    if (reference.length < 2 || reference.length > 100) return badRequest(res, "reference: the transfer reference (2–100 characters)");

    const play = await BeatDevPlay.findOneAndUpdate(
        { _id: id, result: "win", "payout.status": "pending" },
        { $set: { "payout.status": "paid", "payout.reference": reference, "payout.paidAt": new Date(), "payout.paidBy": req.admin!._id } },
        { returnDocument: "after" }
    ).lean();
    if (!play) {
        const exists = await BeatDevPlay.findById(id).select("result payout").lean();
        if (!exists) res.status(404).json({ message: "No such play", code: "PLAY_NOT_FOUND" });
        else if (exists.result !== "win") res.status(409).json({ message: "Only wins have a prize", code: "NOT_A_WIN" });
        else res.status(409).json({ message: "Already marked paid", code: "ALREADY_PAID" });
        return;
    }
    await logAdminAction(req, "beatdev_paid", { id: play.user.toString(), username: play.username }, { amount: play.payout!.amount, reference, playId: id });
    console.log(`[admin] ${req.admin!.email} marked ₦${play.payout!.amount} to ${play.username} paid (${reference})`);
    const [view] = await playViews([play]);
    res.json({ play: view });
};

// What the admin site shows on a player's page.
export async function beatDevProfile(userId: string) {
    const u = await User.findById(userId).select("+payoutAccount").lean();
    const account = u?.payoutAccount ?? null;
    const used = await BeatDevPlay.exists(usedGoQuery(userId, account));
    return {
        payoutAccount: account
            ? { bankCode: account.bankCode, bankName: account.bankName, accountNumber: account.accountNumber, accountName: account.accountName, verifiedAt: account.verifiedAt }
            : null,
        beatDevEligible: !used,
    };
}

// DELETE /api/admin/users/:ref/payout-account → { cleared: true }
// So they can add a different bank account. Past plays keep the account they used.
export const clearPayoutAccount = async (req: Request, res: Response) => {
    const id = await findUserId(String(req.params.ref));
    if (!id) {
        res.status(404).json({ message: "No player with that id or username", code: "USER_NOT_FOUND" });
        return;
    }
    const u = await User.findById(id).select("username +payoutAccount").lean();
    if (!u?.payoutAccount) {
        res.status(409).json({ message: "They have no bank account saved", code: "NO_ACCOUNT" });
        return;
    }
    await User.updateOne({ _id: id }, { $unset: { payoutAccount: 1 } });
    const a = u.payoutAccount;
    await logAdminAction(req, "bank_clear", { id: id.toString(), username: u.username }, { bankName: a.bankName, last4: a.accountNumber.slice(-4), accountName: a.accountName });
    res.json({ cleared: true });
};
