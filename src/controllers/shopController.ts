import { Request, Response } from "express";
import { ARCHETYPE_IDS, isArchetypeId } from "../game/archetypes";
import { BIRO_PRICES, ownsBiro } from "../game/economy";
import { buyBiro } from "../services/shop";

// GET /api/shop  (protected) — your coins, and every biro with its price and whether you own it.
export const getShop = async (req: Request, res: Response) => {
    const user = req.user!;
    res.json({
        coins: user.coins ?? 0,
        biros: ARCHETYPE_IDS.map((id) => ({ id, price: BIRO_PRICES[id], owned: ownsBiro(user.ownedBiros, id) })),
    });
};

// POST /api/shop/biros/:id/buy  (protected) — spend coins on a biro.
export const buy = async (req: Request, res: Response) => {
    const id = req.params.id;
    if (!isArchetypeId(id)) {
        res.status(404).json({ message: "No biro with that name.", code: "UNKNOWN_BIRO" });
        return;
    }

    const result = await buyBiro(req.user!._id.toString(), id);
    if (result.ok) {
        res.json({ coins: result.coins, ownedBiros: result.ownedBiros });
        return;
    }
    switch (result.error) {
        case "ALREADY_OWNED":
            res.status(409).json({ message: "You already own this biro.", code: result.error });
            return;
        case "NOT_ENOUGH_COINS": {
            const short = BIRO_PRICES[id] - (result.coins ?? 0);
            res.status(400).json({ message: `You need ${short} more coins.`, code: result.error, coins: result.coins });
            return;
        }
        default:
            res.status(401).json({ message: "User not found", code: result.error });
    }
};
