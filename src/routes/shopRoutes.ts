import { Router } from "express";
import { buy, buySkinHandler, buyTrailHandler, getShop } from "../controllers/shopController";
import { protect } from "../middleware/protect";

const router = Router();

router.get("/", protect, getShop);
router.post("/biros/:id/buy", protect, buy);
router.post("/skins/:id/buy", protect, buySkinHandler);
router.post("/trails/:id/buy", protect, buyTrailHandler);

export default router;
