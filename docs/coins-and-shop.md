# Coins and the biro shop

## Earning coins (online matches only)

| Result | Coins |
|---|---|
| Win | 30 |
| Draw | 15 |
| Loss, played to the end | 10 |
| First win of the day | +20 extra |
| You forfeit, disconnect or go AFK | 0 |
| Nobody flicked (e.g. a forfeit during biro selection) | 0 for both |
| Abandoned (both players gone) | 0 |

- vs Computer pays nothing: it runs in the browser, so a win there could be faked.
- The day resets at midnight West Africa Time (UTC+1).
- Coins are paid in the same database write as the rating and stats, so a retried save never pays twice.
- After the match each player gets `biro_match_rewards` (rating change, coins earned, new balance).

## Prices

| Biro | Price |
|---|---|
| Lucky, Leo Smart | free |
| Bik | 900 |
| Lucky Racer, Multi Colour | 1700 |

A typical match pays about 20 coins (wins and losses averaged), plus up to 20 a day from the bonus. That is roughly 35–45 matches for a Bik and 70–85 for Racer or Multi.

## Skins

Every biro has its default look (free) plus 6 skins. They change the picture only, never the physics.

| Tier (2 per biro) | Price |
|---|---|
| Regular | 400 coins |
| Rare | 800 coins |
| Legendary | ₦2,500 real money, coming with card payments (shown as "Coming soon") |

- You need the biro before you can buy its skins.
- Skins are never a free trial: only owned ones can be played, vs Computer too (the loadout screen blocks it; vs Computer runs in the browser). Online the server also checks (`SKIN_LOCKED`). Any skin can still be looked at.
- `POST /api/shop/skins/:id/buy`, the same single atomic update as biros.
- The list lives in `src/game/skins.ts` (server) and `components/pen-fight/skins.ts` (frontend, with names and pictures). Keep them in sync.

## Flick trails

The streak a biro leaves as it slides across the desk. Looks only, never physics. A trail isn't tied to a biro: it goes with whichever one you pick. No trail is the default (free).

| Trail | Tier | Price |
|---|---|---|
| Ink Spill, Chalk Dust | Regular | 400 coins |
| Green White Green, Rainbow | Rare | 800 coins |
| Fire, Shine Shine | Legendary | ₦2,000 real money, coming with card payments ("Soon") |

- Same rules as skins: never a free trial, so only owned trails can be played, vs Computer too (the loadout screen blocks it). Online the server also checks (`TRAIL_LOCKED`). Nothing else needs owning first.
- `POST /api/shop/trails/:id/buy`, the same single atomic update as biros and skins.
- Both players see both trails. Like the biro and skin, the opponent's trail stays hidden until setup ends.
- Drawn in code on the frontend (no pictures to load), from how far each pen moved since the last frame, so they look the same vs Computer and when replaying an online flick.
- The list lives in `src/game/trails.ts` (server) and `components/pen-fight/trails.ts` (frontend, with names and drawing). Keep them in sync.

## Locked online, free to try vs Computer

- vs Computer: every biro can be picked in its default look; unowned ones are tagged "Trial". Skins and trails are not: only owned ones.
- Online: only biros you own. The server checks when you pick (`biro_submit_setup`) and when you send a challenge (`challenge_send`), and returns `BIRO_LOCKED` otherwise.
- Not picking in time online gives you a Lucky (free).

## Buying

`POST /api/shop/biros/:id/buy` uses one atomic update: it takes the coins only if you have enough and don't already own the biro. A double click or two tabs can't buy twice or go below zero.

## Coin packs (planned, Flutterwave)

Coins bought with naira. Base rate ₦2 per coin; bigger packs add a bonus.

| Price | Coins | Bonus |
|---|---|---|
| ₦1,000 | 500 | none |
| ₦2,000 | 1,050 | +5% |
| ₦3,000 | 1,650 | +10% |
| ₦4,000 | 2,400 | +20% ("Popular") |
| ₦8,000 | 5,500 | +38% ("Best value") |

- Legendaries are priced above what a rare item costs in coins (800 coins ≈ ₦1,600), so the top tier never looks cheaper than the one below it.
- The frontend has the buying screen (click your coin balance on the home page or in the inventory), but Pay doesn't start a payment yet. The pack list is in the frontend's `components/pen-fight/coin-packs.ts` for now; when payments go in it moves here (next to `BIRO_PRICES`) and the client fetches it.
- Payment flow: the server starts a Flutterwave checkout and saves a pending payment; Flutterwave's confirmation (signature and amount checked) marks it paid and adds the coins in one update, safe to repeat. Coins are never added on the client's word.

## Where things live

- Prices and payout rules: `src/game/economy.ts` (biros, skins, trails). This is what the server charges.
- Shop: `src/services/shop.ts`, `src/controllers/shopController.ts`, `/api/shop`.
- Payout: `src/services/matchResults.ts`.
- The frontend copies the prices for display: `archetypes.ts` (`price`), `skins.ts` and `trails.ts` (`SKIN_PRICES`, `TRAIL_PRICES`). When you change a price, change both.
