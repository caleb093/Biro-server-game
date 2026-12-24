import { Request, Response } from "express";
import User from "../models/userSchema";
import { BeatDevPlay } from "../models/beatDevSchema";
import { beatDev, maskAccount, usedGoQuery } from "../managers/beatDev";
import { listBanks, resolveAccount } from "../services/flutterwave";
import { Limiter, tooManyRequests } from "../middleware/rateLimit";

// Beat the Dev over REST: the banner for anyone, and the player's bank account
// (checked with the bank through Flutterwave, then locked). Joining, leaving and
// the queue itself are socket events (sockets/beatdev.socket.ts).

// Bank checks cost money and Flutterwave limits them: a few per player, and a cap overall.
const checksPerUser = new Limiter(10, 60 * 60_000);
const checksOverall = new Limiter(300, 60 * 60_000);
// A check the player just saw, so saving doesn't ask the bank again.
const CHECK_KEPT_MS = 15 * 60_000;
const recentChecks = new Map<string, { bankCode: string; accountNumber: string; bankName: string; accountName: string; at: number }>();

const NUBAN = /^\d{10}$/;

const BANK_ERRORS = {
    ACCOUNT_NOT_FOUND: { status: 404, message: "We couldn't find that account. Check the number and the bank." },
    BANK_CHECK_UNAVAILABLE: { status: 503, message: "We can't check bank accounts right now. Please try again in a few minutes." },
} as const;

// GET /api/beatdev  (public) → { live, prize, full }
export const getState = (_req: Request, res: Response) => {
    res.set("Cache-Control", "public, max-age=10");
    res.json(beatDev.publicState());
};

// GET /api/beatdev/me  (protected)
// → { account: { bankName, accountName, last4 } | null, eligible, play, me }
//   play: their last match against the Dev (not counting void ones), with the prize status for a win.
export const getMe = async (req: Request, res: Response) => {
    const userId = req.user!._id.toString();
    const [u, play] = await Promise.all([
        User.findById(userId).select("+payoutAccount").lean(),
        BeatDevPlay.findOne({ user: userId, result: { $ne: "void" } }).sort({ startedAt: -1 }).lean(),
    ]);
    const account = u?.payoutAccount ?? null;
    const used = await BeatDevPlay.exists(usedGoQuery(userId, account));
    res.json({
        account: account ? maskAccount(account) : null,
        eligible: !used,
        play: play
            ? {
                  result: play.result,
                  prize: play.prize,
                  payout: play.payout ? { status: play.payout.status, paidAt: play.payout.paidAt } : null,
                  startedAt: play.startedAt,
              }
            : null,
        me: beatDev.meView(userId),
    });
};

// GET /api/beatdev/banks  (protected) → { banks: [{ code, name }] }
export const getBanks = async (_req: Request, res: Response) => {
    try {
        res.json({ banks: await listBanks() });
    } catch (err: any) {
        console.error(`[beatdev] bank list failed: ${err?.message ?? err}`);
        res.status(503).json({ message: BANK_ERRORS.BANK_CHECK_UNAVAILABLE.message, code: "BANK_CHECK_UNAVAILABLE" });
    }
};

// Validate { bankCode, accountNumber } and ask the bank for the name. Answers the
// request itself on any failure (returns null).
async function checkAccount(req: Request, res: Response) {
    const userId = req.user!._id.toString();
    const { bankCode, accountNumber } = req.body ?? {};
    if (typeof accountNumber !== "string" || !NUBAN.test(accountNumber)) {
        res.status(400).json({ message: "Account numbers are 10 digits.", code: "INVALID_ACCOUNT_NUMBER" });
        return null;
    }
    if (typeof bankCode !== "string" || bankCode.length > 20) {
        res.status(400).json({ message: "Pick your bank.", code: "INVALID_BANK" });
        return null;
    }
    let bankName: string | undefined;
    try {
        bankName = (await listBanks()).find((b) => b.code === bankCode)?.name;
    } catch {
        res.status(503).json({ message: BANK_ERRORS.BANK_CHECK_UNAVAILABLE.message, code: "BANK_CHECK_UNAVAILABLE" });
        return null;
    }
    if (!bankName) {
        res.status(400).json({ message: "Pick your bank.", code: "INVALID_BANK" });
        return null;
    }

    const cached = recentChecks.get(userId);
    if (cached && cached.bankCode === bankCode && cached.accountNumber === accountNumber && Date.now() - cached.at < CHECK_KEPT_MS) {
        return cached;
    }

    const wait = Math.max(checksPerUser.blockedFor(userId), checksOverall.blockedFor("all"));
    if (wait > 0) {
        tooManyRequests(res, wait);
        return null;
    }
    checksPerUser.hit(userId);
    checksOverall.hit("all");

    const r = await resolveAccount(bankCode, accountNumber);
    if (!r.ok) {
        const e = BANK_ERRORS[r.error];
        res.status(e.status).json({ message: e.message, code: r.error });
        return null;
    }
    const check = { bankCode, accountNumber, bankName, accountName: r.accountName, at: Date.now() };
    recentChecks.set(userId, check);
    return check;
}

// POST /api/beatdev/account/check  (protected)  { bankCode, accountNumber }
// → { bankName, accountName } — for the player to confirm before saving.
export const checkAccountHandler = async (req: Request, res: Response) => {
    const check = await checkAccount(req, res);
    if (!check) return;
    res.json({ bankName: check.bankName, accountName: check.accountName });
};

// POST /api/beatdev/account  (protected)  { bankCode, accountNumber } → { account }
// Saves where prizes go. Once saved it's locked; only an admin can clear it.
export const saveAccount = async (req: Request, res: Response) => {
    const userId = req.user!._id.toString();
    const existing = await User.findById(userId).select("+payoutAccount").lean();
    if (existing?.payoutAccount) {
        res.status(409).json({ message: "Your bank account is already saved. Ask us if it needs changing.", code: "ACCOUNT_LOCKED" });
        return;
    }
    const check = await checkAccount(req, res);
    if (!check) return;

    try {
        const saved = await User.updateOne(
            { _id: userId, "payoutAccount.accountNumber": { $exists: false } },
            {
                $set: {
                    payoutAccount: {
                        bankCode: check.bankCode,
                        bankName: check.bankName,
                        accountNumber: check.accountNumber,
                        accountName: check.accountName,
                        verifiedAt: new Date(),
                    },
                },
            }
        );
        if (saved.matchedCount === 0) {
            res.status(409).json({ message: "Your bank account is already saved. Ask us if it needs changing.", code: "ACCOUNT_LOCKED" });
            return;
        }
    } catch (err: any) {
        if (err?.code === 11000) {
            res.status(409).json({ message: "That bank account is already linked to another player.", code: "ACCOUNT_IN_USE" });
            return;
        }
        throw err;
    }
    recentChecks.delete(userId);
    console.log(`[beatdev] ${req.user!.username} saved a bank account (${check.bankName} ****${check.accountNumber.slice(-4)})`);
    res.status(201).json({ account: maskAccount(check) });
};
