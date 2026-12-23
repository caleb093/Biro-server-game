import { Request } from "express";
import { AdminAction, AdminLog } from "../models/adminLogSchema";
import { bestEffort } from "../utils/bestEffort";

// Records an admin action in the audit log (models/adminLogSchema.ts). Called after
// the action has been saved, and awaited so the record is there by the time the
// admin site reloads; a failed write is retried and logged, never undoes the action.
export function logAdminAction(
    req: Request,
    action: AdminAction,
    target?: { id: string; username: string },
    details?: Record<string, unknown>
): Promise<void> {
    const admin = req.admin!;
    return bestEffort(`audit log ${action} by ${admin.email}`, () =>
        AdminLog.create({
            admin: admin._id,
            adminEmail: admin.email,
            action,
            target: target?.id,
            targetUsername: target?.username,
            details,
            ip: req.ip,
        })
    );
}
