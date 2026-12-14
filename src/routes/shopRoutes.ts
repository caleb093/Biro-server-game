import { Router } from "express";
import { buy, buySkinHandler, getShop } from "../controllers/shopController";
import { protect } from "../middleware/protect";

const router = Router();

router.get("/", protect, getShop);
router.post("/biros/:id/buy", protect, buy);
router.post("/skins/:id/buy", protect, buySkinHandler);

export default router;
