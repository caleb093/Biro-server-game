import { Request, Response, NextFunction } from "express";
import { Admin, AdminDocument } from "../models/adminSchema";
import { verifyAdminToken } from "../utils/auth";

declare global {
    namespace Express {
        interface Request {
            admin?: AdminDocument;
        }
    }
}

// Admin API guard. Requires "Authorization: Bearer <admin token>" (from
// POST /api/admin/login or /signup; player tokens are refused), and re-checks the
// account on every request, so removing an admin takes effect at once. Attaches
// the admin as req.admin.
export const requireAdmin = async (req: Request, res: Response, next: NextFunction) => {
    const header = req.headers.authorization;
    if (!header?.startsWith("Bearer ")) {
        res.status(401).json({ message: "Not authorized, no token", code: "NO_TOKEN" });
        return;
    }

    let adminId: string;
    try {
        adminId = verifyAdminToken(header.slice("Bearer ".length)).id;
    } catch {
        res.status(401).json({ message: "Not authorized, token failed", code: "BAD_TOKEN" });
        return;
    }

    const admin = await Admin.findById(adminId);
    if (!admin) {
        res.status(403).json({ message: "Not an admin", code: "NOT_ADMIN" });
        return;
    }

    req.admin = admin;
    next();
};
