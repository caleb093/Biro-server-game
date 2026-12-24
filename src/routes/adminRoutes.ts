import { Router } from "express";
import { requireAdmin } from "../middleware/requireAdmin";
import { Limiter, limitByIp } from "../middleware/rateLimit";
import { adminLogin, adminMe, adminSignup, signupStatus } from "../controllers/admin/auth";
import { dailyStats, dashboard, loadoutStats } from "../controllers/admin/stats";
import { live } from "../controllers/admin/live";
import { adjustCoins, ban, getUser, listUsers, unban } from "../controllers/admin/users";
import { getMatch, listMatches } from "../controllers/admin/matches";
import { listAudit, listCoins } from "../controllers/admin/history";
import {
    clearPayoutAccount,
    closeBeatDev,
    endBeatDev,
    getBeatDev,
    listPlays,
    markPaid,
    removeFromQueue,
    reopenBeatDev,
    resetGoes,
    setDevAccount,
    startBeatDev,
} from "../controllers/admin/beatDev";

// Admin API, for the admin site. Everything except /signup and /login needs an admin token
// (see middleware/requireAdmin.ts). Reference: docs/admin-api.md.

const router = Router();

router.get("/signup", signupStatus);
router.post("/signup", limitByIp(new Limiter(10, 15 * 60_000)), adminSignup); // only works while there are no admins
router.post("/login", limitByIp(new Limiter(30, 15 * 60_000)), adminLogin); // 30 attempts / 15 min per IP

router.use(requireAdmin);

router.get("/me", adminMe);

router.get("/dashboard", dashboard);
router.get("/stats/daily", dailyStats);
router.get("/stats/loadouts", loadoutStats);
router.get("/live", live);

router.get("/users", listUsers);
router.get("/users/:ref", getUser);
router.post("/users/:ref/ban", ban);
router.post("/users/:ref/unban", unban);
router.post("/users/:ref/coins", adjustCoins);
router.delete("/users/:ref/payout-account", clearPayoutAccount);

router.get("/matches", listMatches);
router.get("/matches/:matchId", getMatch);

router.get("/coins", listCoins);
router.get("/audit", listAudit);

router.get("/beatdev", getBeatDev);
router.post("/beatdev/start", startBeatDev);
router.post("/beatdev/reopen", reopenBeatDev);
router.post("/beatdev/close", closeBeatDev);
router.post("/beatdev/end", endBeatDev);
router.post("/beatdev/dev", setDevAccount);
router.delete("/beatdev/queue/:userId", removeFromQueue);
router.post("/beatdev/reset", resetGoes);
router.get("/beatdev/plays", listPlays);
router.post("/beatdev/plays/:id/paid", markPaid);

export default router;
