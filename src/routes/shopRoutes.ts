import { Router } from "express";
import { buy, getShop } from "../controllers/shopController";
import { protect } from "../middleware/protect";

const router = Router();

router.get("/", protect, getShop);
router.post("/biros/:id/buy", protect, buy);

export default router;
