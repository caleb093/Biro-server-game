import { Router } from "express";
import { protect } from "../middleware/protect";
import { checkAccountHandler, getBanks, getMe, getState, saveAccount } from "../controllers/beatDevController";

// Beat the Dev (docs/beat-the-dev.md). The queue itself is socket events.
const router = Router();

router.get("/", getState);
router.get("/me", protect, getMe);
router.get("/banks", protect, getBanks);
router.post("/account/check", protect, checkAccountHandler);
router.post("/account", protect, saveAccount);

export default router;
