import { Request, Response } from "express";
import { Admin, AdminDocument } from "../../models/adminSchema";
import { Limiter, tooManyRequests } from "../../middleware/rateLimit";
import { DUMMY_PASSWORD_HASH, hashPassword, signAdminToken, verifyPassword } from "../../utils/auth";
import { logAdminAction } from "../../services/adminLog";

// Admin accounts: email + password (models/adminSchema.ts). The first sign-up is the
// admin; after that sign-up is closed and only login works. Emails aren't verified.
//
// Login failures get one answer, so it doesn't reveal whether the email exists.
// 5 failures for one email from one IP, or 20 from anywhere, pause it for 15 minutes.
const failedFromIp = new Limiter(5, 15 * 60_000);
const failedForAccount = new Limiter(20, 15 * 60_000);
const PASSWORD_MIN = 8;
const PASSWORD_MAX = 128;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export const adminView = (admin: Pick<AdminDocument, "_id" | "email">) => ({ id: admin._id.toString(), email: admin.email });

function readCredentials(req: Request): { email: string; password: string } | null {
    const { email, password } = (req.body ?? {}) as Record<string, unknown>;
    if (typeof email !== "string" || typeof password !== "string") return null;
    return { email: email.trim().toLowerCase(), password };
}

const signupOpen = async () => (await Admin.countDocuments({})) === 0;

// GET /api/admin/signup → { open }   (true until the first admin signs up)
export const signupStatus = async (_req: Request, res: Response) => {
    res.json({ open: await signupOpen() });
};

// POST /api/admin/signup  { email, password } → { token, admin }
export const adminSignup = async (req: Request, res: Response) => {
    const creds = readCredentials(req);
    if (!creds || !EMAIL_RE.test(creds.email) || creds.email.length > 254) {
        res.status(400).json({ message: "Enter a valid email address", code: "BAD_REQUEST" });
        return;
    }
    if (creds.password.length < PASSWORD_MIN || creds.password.length > PASSWORD_MAX) {
        res.status(400).json({ message: `Password must be ${PASSWORD_MIN}–${PASSWORD_MAX} characters`, code: "BAD_REQUEST" });
        return;
    }
    const closed = () => res.status(403).json({ message: "Sign-up is closed. Log in instead.", code: "SIGNUP_CLOSED" });
    if (!(await signupOpen())) return closed();

    let admin: AdminDocument;
    try {
        admin = await Admin.create({ email: creds.email, passwordHash: await hashPassword(creds.password), first: true });
    } catch (err) {
        // Someone else signed up first (the unique index on `first`).
        if ((err as { code?: number }).code === 11000) return closed();
        throw err;
    }

    req.admin = admin;
    await logAdminAction(req, "signup");
    console.log(`[admin] ${admin.email} signed up from ${req.ip}`);
    res.status(201).json({ token: signAdminToken(admin._id.toString()), admin: adminView(admin) });
};

// POST /api/admin/login  { email, password } → { token, admin }
export const adminLogin = async (req: Request, res: Response) => {
    const creds = readCredentials(req);
    if (!creds || creds.password.length > PASSWORD_MAX) {
        res.status(400).json({ message: "Email and password are required", code: "BAD_REQUEST" });
        return;
    }

    const accountIpKey = `${creds.email}|${req.ip ?? "unknown"}`;
    const wait = Math.max(failedFromIp.blockedFor(accountIpKey), failedForAccount.blockedFor(creds.email));
    if (wait > 0) {
        tooManyRequests(res, wait);
        return;
    }

    const admin = await Admin.findOne({ email: creds.email }).select("+passwordHash");
    // Always run a hash check, even for unknown emails, so timing doesn't leak which exist.
    const passwordOk = await verifyPassword(creds.password, admin?.passwordHash ?? (await DUMMY_PASSWORD_HASH));
    if (!admin || !passwordOk) {
        failedFromIp.hit(accountIpKey);
        failedForAccount.hit(creds.email);
        if (admin) console.warn(`[admin] failed login for ${admin.email} from ${req.ip}`);
        res.status(401).json({ message: "Wrong email or password", code: "INVALID_LOGIN" });
        return;
    }

    failedFromIp.reset(accountIpKey);
    req.admin = admin;
    await logAdminAction(req, "login");
    console.log(`[admin] ${admin.email} logged in from ${req.ip}`);
    res.json({ token: signAdminToken(admin._id.toString()), admin: adminView(admin) });
};

// GET /api/admin/me → { admin } (checks the session is still good)
export const adminMe = (req: Request, res: Response) => {
    res.json({ admin: adminView(req.admin!) });
};
