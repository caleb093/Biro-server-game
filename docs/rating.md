# How match ratings work

Online matches use **Glicko-2**. The code is in `src/game/rating.ts`.

## Each player has

- **Rating**: the game's guess of how good you are. Everyone starts at **1500**.
- **RD** (rating deviation): how unsure that guess is. It starts at **350** and shrinks as you play. A settled player sits around **60**.
- **Volatility**: how erratic your results are. It starts at 0.06 and rarely matters.

## After every match

1. **Predict.** The rating gap gives each player a win chance. A gap of 200 means 76% for the higher-rated player and 24% for the lower-rated one.
2. **Surprise.** Surprise = result − prediction (win = 1, draw = 0.5, loss = 0).
3. **Step size.** Roughly RD² ÷ 174. A big RD gives a big step. It's smaller when the opponent's RD is high, because a result against an unknown player counts for less.
4. **Update.** New rating = old rating + step size × surprise.
5. **RD shrinks**, because the match gave more evidence. It's saved for next time.

A brand-new player (RD 350) moves about **±160** in their first match.

## Worked example: 1500 vs 1700

You're rated 1500 and your opponent is 1700. You've both played plenty of matches recently, so both RDs are 60.

1. **Predict.** The gap is 200, so you have a **24%** chance (0.24) and your opponent has 76%.
2. **Step size.** Your RD is 60, so the step size ≈ 60² ÷ 174 ≈ **21** points.
3. **Surprise and change:**

| Result | Surprise | Change (21 × surprise) | Your new rating |
|---|---|---|---|
| Win | 1 − 0.24 = +0.76 | **+16** | 1516 |
| Draw | 0.5 − 0.24 = +0.26 | **+5** | 1505 |
| Loss | 0 − 0.24 = −0.24 | **−5** | 1495 |

4. **RD.** Yours stays at about 60. The match shrinks it, and the small built-in growth adds it back.

Your opponent moves the opposite way: if you win, they drop 16.

**The same match after a month away:** your RD starts at 83 instead of 60, so the step size is about 38. A win would then be **+29** and a loss **−9**. You move faster until the system is sure of you again.

## Time away

RD grows with every day since your last match. No background job does this: the growth is worked out when your next match ends, using `ratedAt`. For example, RD 60 becomes 83 after a month and 208 after a year.

## Matchmaking

Quick match pairs players by rating (`src/managers/matchmaker.ts`). The allowed gap widens the longer someone waits:

| Waiting | Allowed rating gap |
|---|---|
| 0–5 s | ±200 |
| 5–10 s | ±400 |
| 10 s+ | anyone |

- When two players could be paired, the one who has waited longer decides the range.
- Each player is paired with the closest rating in range, oldest searcher first.
- While 2 or more players are waiting, the queue is re-checked once a second, because ranges widen over time. The check stops when fewer than 2 are left.

## Rules

- You need **5 rated matches** to appear on the leaderboard. Before that, your rating is shown with a "?".
- **Forfeits, disconnects and going AFK count as a loss** for the player who left. Abandoned matches (both players left) aren't rated.
- To give existing players ratings from their past matches, run `npm run backfill:ratings` (a dry run that saves nothing), then `npm run backfill:ratings -- --write`.
