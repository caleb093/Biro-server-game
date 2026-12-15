import { Request, Response } from "express";
import { ARCHETYPE_IDS, isArchetypeId } from "../game/archetypes";
import { BIRO_PRICES, ownsBiro, skinPrice, trailPrice } from "../game/economy";
import { SKINS, SKIN_IDS, isSkinId } from "../game/skins";
import { TRAILS, TRAIL_IDS, isTrailId } from "../game/trails";
import { buyBiro, buySkin, buyTrail } from "../services/shop";

// GET /api/shop  (protected) — your coins, and every biro, skin and trail with its
// price and whether you own it. A price is null when it isn't sold for coins (legendary).
export const getShop = async (req: Request, res: Response) => {
    const user = req.user!;
    res.json({
        coins: user.coins ?? 0,
        biros: ARCHETYPE_IDS.map((id) => ({ id, price: BIRO_PRICES[id], owned: ownsBiro(user.ownedBiros, id) })),
        skins: SKIN_IDS.map((id) => ({ id, ...SKINS[id], price: skinPrice(id), owned: (user.ownedSkins ?? []).includes(id) })),
        trails: TRAIL_IDS.map((id) => ({ id, ...TRAILS[id], price: trailPrice(id), owned: (user.ownedTrails ?? []).includes(id) })),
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

// POST /api/shop/skins/:id/buy  (protected) — spend coins on a skin.
export const buySkinHandler = async (req: Request, res: Response) => {
    const id = req.params.id;
    if (!isSkinId(id)) {
        res.status(404).json({ message: "No skin with that name.", code: "UNKNOWN_SKIN" });
        return;
    }

    const result = await buySkin(req.user!._id.toString(), id);
    if (result.ok) {
        res.json({ coins: result.coins, ownedSkins: result.ownedSkins });
        return;
    }
    switch (result.error) {
        case "NOT_FOR_SALE":
            res.status(403).json({ message: "Legendary skins are coming soon.", code: result.error });
            return;
        case "ALREADY_OWNED":
            res.status(409).json({ message: "You already own this skin.", code: result.error });
            return;
        case "BIRO_REQUIRED":
            res.status(400).json({ message: "Unlock this biro first.", code: result.error });
            return;
        case "NOT_ENOUGH_COINS": {
            const short = (skinPrice(id) ?? 0) - (result.coins ?? 0);
            res.status(400).json({ message: `You need ${short} more coins.`, code: result.error, coins: result.coins });
            return;
        }
        default:
            res.status(401).json({ message: "User not found", code: result.error });
    }
};

// POST /api/shop/trails/:id/buy  (protected) — spend coins on a flick trail.
export const buyTrailHandler = async (req: Request, res: Response) => {
    const id = req.params.id;
    if (!isTrailId(id)) {
        res.status(404).json({ message: "No trail with that name.", code: "UNKNOWN_TRAIL" });
        return;
    }

    const result = await buyTrail(req.user!._id.toString(), id);
    if (result.ok) {
        res.json({ coins: result.coins, ownedTrails: result.ownedTrails });
        return;
    }
    switch (result.error) {
        case "NOT_FOR_SALE":
            res.status(403).json({ message: "Legendary trails are coming soon.", code: result.error });
            return;
        case "ALREADY_OWNED":
            res.status(409).json({ message: "You already own this trail.", code: result.error });
            return;
        case "NOT_ENOUGH_COINS": {
            const short = (trailPrice(id) ?? 0) - (result.coins ?? 0);
            res.status(400).json({ message: `You need ${short} more coins.`, code: result.error, coins: result.coins });
            return;
        }
        default:
            res.status(401).json({ message: "User not found", code: result.error });
    }
};
