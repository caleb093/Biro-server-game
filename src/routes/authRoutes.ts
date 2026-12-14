import { Router } from "express";
import { login, me, register } from "../controllers/authController";
import { protect } from "../middleware/protect";
import { Limiter, limitByIp } from "../middleware/rateLimit";

const router = Router();

// Per IP. Loose on purpose: a whole school or a mobile network can share one IP,
// so these only stop one machine flooding us (every attempt runs a deliberately
// slow password hash). Password guessing is capped per account in authController.
const registerLimit = limitByIp(new Limiter(40, 60 * 60_000));  // 40 accounts / hour
const loginLimit = limitByIp(new Limiter(200, 15 * 60_000));    // 200 attempts / 15 min

router.post("/register", registerLimit, register);
router.post("/login", loginLimit, login);
router.get("/me", protect, me);

export default router;
