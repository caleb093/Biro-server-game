import mongoose, { Schema, Types } from "mongoose";

// Audit log: one record per admin action (who, what, to whom, when, from where).
// Written by services/adminLog.ts. Never edited or deleted by the API.

export type AdminAction =
    | "signup" | "login" | "ban" | "unban" | "coins"
    // Beat the Dev (controllers/admin/beatDev.ts)
    | "beatdev_on" | "beatdev_reopen" | "beatdev_close" | "beatdev_off" | "beatdev_dev"
    | "beatdev_remove" | "beatdev_reset" | "beatdev_paid" | "bank_clear";
export const ADMIN_ACTIONS: AdminAction[] = [
    "signup", "login", "ban", "unban", "coins",
    "beatdev_on", "beatdev_reopen", "beatdev_close", "beatdev_off", "beatdev_dev",
    "beatdev_remove", "beatdev_reset", "beatdev_paid", "bank_clear",
];

export interface IAdminLog {
    admin: Types.ObjectId;         // models/adminSchema.ts
    adminEmail: string;
    action: AdminAction;
    target?: Types.ObjectId;       // the player it was done to (not for signup/login or switching Beat the Dev on/off)
    targetUsername?: string;
    details?: Record<string, unknown>; // ban/unban: { reason }; coins: { amount, balance, note }; Beat the Dev: see docs/admin-api.md
    ip?: string;
    createdAt: Date;
}

const adminLogSchema = new Schema<IAdminLog>(
    {
        admin: { type: Schema.Types.ObjectId, ref: "Admin", required: true },
        adminEmail: { type: String, required: true },
        action: { type: String, enum: ADMIN_ACTIONS, required: true },
        target: { type: Schema.Types.ObjectId, ref: "User", default: undefined },
        targetUsername: { type: String, default: undefined },
        details: { type: Schema.Types.Mixed, default: undefined },
        ip: { type: String, default: undefined },
    },
    { timestamps: { createdAt: true, updatedAt: false } }
);

// Newest first is the _id index. These narrow it to one admin or one player.
adminLogSchema.index({ admin: 1, _id: -1 });
adminLogSchema.index({ target: 1, _id: -1 }, { partialFilterExpression: { target: { $exists: true } } });

export const AdminLog = mongoose.model<IAdminLog>("AdminLog", adminLogSchema);
