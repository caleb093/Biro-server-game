import { Request, Response } from "express";
import { CoinTransaction, CoinTransactionType, COIN_TRANSACTION_TYPES } from "../../models/coinTransactionSchema";
import { AdminAction, ADMIN_ACTIONS, AdminLog } from "../../models/adminLogSchema";
import { Admin } from "../../models/adminSchema";
import { adminEmailsFor, findUserId, isObjectId, pageOf, pageSize, queryBefore, queryString, usernamesFor } from "./params";

// GET /api/admin/coins?user=&type=&before=&limit=
//   user — id or username: only their history;  type — match | biro | skin | trail | admin
// → { transactions, nextCursor }   (newest first)
export const listCoins = async (req: Request, res: Response) => {
    const type = queryString(req, "type") as CoinTransactionType | undefined;
    const before = queryBefore(req);
    if ((type && !COIN_TRANSACTION_TYPES.includes(type)) || before === null) {
        res.status(400).json({ message: `type: ${COIN_TRANSACTION_TYPES.join(" | ")}; before: a cursor`, code: "BAD_REQUEST" });
        return;
    }
    const query: Record<string, unknown> = {};
    const userRef = queryString(req, "user");
    if (userRef) {
        const userId = await findUserId(userRef);
        if (!userId) {
            res.status(404).json({ message: "No player with that id or username", code: "USER_NOT_FOUND" });
            return;
        }
        query.user = userId;
    }
    if (type) query.type = type;
    if (before) query._id = { $lt: before };

    const limit = pageSize(req);
    const docs = await CoinTransaction.find(query).sort({ _id: -1 }).limit(limit + 1).lean();
    const { items, nextCursor } = pageOf(docs, limit);
    const [names, emails] = await Promise.all([usernamesFor(items.map((t) => t.user)), adminEmailsFor(items.map((t) => t.by))]);
    const named = (id: unknown) => (id ? { id: String(id), username: names.get(String(id)) ?? null } : null);

    res.json({
        transactions: items.map((t) => ({
            id: t._id.toString(),
            user: named(t.user),
            type: t.type,
            amount: t.amount,
            balance: t.balance,
            matchId: t.matchId ?? null,
            bonus: t.bonus ?? null,
            item: t.item ?? null,
            by: t.by ? { id: t.by.toString(), email: emails.get(t.by.toString()) ?? null } : null, // type admin
            note: t.note ?? null,   // type admin
            createdAt: t.createdAt,
        })),
        nextCursor,
    });
};

// GET /api/admin/audit?admin=&target=&action=&before=&limit=
//   admin — admin id or email;  target — player id or username;  action — signup | login | ban | unban | coins
// → { entries, nextCursor }   (newest first)
export const listAudit = async (req: Request, res: Response) => {
    const action = queryString(req, "action") as AdminAction | undefined;
    const before = queryBefore(req);
    if ((action && !ADMIN_ACTIONS.includes(action)) || before === null) {
        res.status(400).json({ message: `action: ${ADMIN_ACTIONS.join(" | ")}; before: a cursor`, code: "BAD_REQUEST" });
        return;
    }
    const query: Record<string, unknown> = {};
    const adminRef = queryString(req, "admin");
    if (adminRef) {
        const admin = await Admin.findOne(isObjectId(adminRef) ? { _id: adminRef } : { email: adminRef.toLowerCase() }).select("_id").lean();
        if (!admin) {
            res.status(404).json({ message: "No admin with that id or email", code: "ADMIN_NOT_FOUND" });
            return;
        }
        query.admin = admin._id;
    }
    const targetRef = queryString(req, "target");
    if (targetRef) {
        const id = await findUserId(targetRef);
        if (!id) {
            res.status(404).json({ message: "No player with that id or username (target)", code: "USER_NOT_FOUND" });
            return;
        }
        query.target = id;
    }
    if (action) query.action = action;
    if (before) query._id = { $lt: before };

    const limit = pageSize(req);
    const docs = await AdminLog.find(query).sort({ _id: -1 }).limit(limit + 1).lean();
    const { items, nextCursor } = pageOf(docs, limit);
    res.json({
        entries: items.map((e) => ({
            id: e._id.toString(),
            admin: { id: e.admin.toString(), email: e.adminEmail ?? null },
            action: e.action,
            target: e.target ? { id: e.target.toString(), username: e.targetUsername ?? null } : null,
            details: e.details ?? null,
            ip: e.ip ?? null,
            createdAt: e.createdAt,
        })),
        nextCursor,
    });
};
