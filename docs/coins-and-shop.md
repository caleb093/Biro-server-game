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
| Legendary | real money, coming with card payments (shown as "Coming soon") |

- You need the biro before you can buy its skins.
- Same rules as biros: any skin can be tried vs Computer; online only owned ones (`SKIN_LOCKED`).
- `POST /api/shop/skins/:id/buy`, the same single atomic update as biros.
- The list lives in `src/game/skins.ts` (server) and `components/pen-fight/skins.ts` (frontend, with names and pictures). Keep them in sync.

## Locked online, free to try vs Computer

- vs Computer: every biro can be picked; unowned ones are tagged "Trial".
- Online: only biros you own. The server checks when you pick (`biro_submit_setup`) and when you send a challenge (`challenge_send`), and returns `BIRO_LOCKED` otherwise.
- Not picking in time online gives you a Lucky (free).

## Buying

`POST /api/shop/biros/:id/buy` uses one atomic update: it takes the coins only if you have enough and don't already own the biro. A double click or two tabs can't buy twice or go below zero.

## Where things live

- Prices and payout rules: `src/game/economy.ts`. This is what the server charges.
- Shop: `src/services/shop.ts`, `src/controllers/shopController.ts`, `/api/shop`.
- Payout: `src/services/matchResults.ts`.
- The frontend copies the prices in `archetypes.ts` (`price`) for display. When you change a price, change both.
