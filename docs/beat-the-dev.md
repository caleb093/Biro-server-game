# Beat the Dev

Players line up to play the Dev (you) for a cash prize. Entry is free. Each player gets **one go per account and per bank account**. You switch it on from the admin site, call players one at a time from the game, and send prizes by bank transfer yourself.

Code:
- `src/managers/beatDev.ts`: the queue, calls, results.
- `src/models/beatDevSchema.ts`: settings and plays.
- `src/sockets/beatdev.socket.ts`: socket events.
- `src/controllers/beatDevController.ts`: banner and bank account (REST).
- `src/controllers/admin/beatDev.ts`: admin endpoints.
- `src/services/flutterwave.ts`: bank checks.

## Running a session

1. **Admin site → Beat the Dev → set the Dev's account.** This is the game account you play from. Do it once.
2. **Turn it on** with a number of slots (default 20) and a prize in naira. Players now see a "Beat the Dev · Win ₦X" banner under Challenges.
3. Players join the queue. Each one sees their position and a rough wait.
4. In the game, signed in as the Dev, you see the host panel. Press **Next player**. The first player who is online gets "You're up!" and has **30 seconds** to accept. If they don't, they're skipped and their slot frees up.
5. You play a normal best-of-3 match. It's unrated: no rating, stats or coins, and no rematch.
6. When it's over, press Next player again.
7. When every slot is used, new players see "Queue full, try again later". The banner still shows the mode as live.

From there you can:
- **Open again**: start a new batch, and change the slots or prize if you like. Players who already played stop counting against the slots. Players still waiting keep counting.
- **Close**: no new players. Everyone already waiting still gets their match, then it switches off by itself.
- **Turn off now**: everyone waiting is sent away and keeps their go. A match in progress still finishes.

## Slots

A slot is taken by anyone who is waiting, playing, or has played in the current batch.

These free a slot (the player keeps their go):
- leaving the queue;
- being skipped;
- being offline for more than 60 seconds;
- being removed on the admin site.

## One go each

A player's go is used up **when their match starts**. A database record (`BeatDevPlay`, with `counts: true`) blocks a second go for that account and for that bank account. Unique indexes enforce it, so two tabs or a race can't get around it.

The match **doesn't count**, and the player goes back to the **front** of the queue, if it broke on the Dev's side:
- you forfeit;
- you disconnect for more than 30 seconds;
- you go idle (three missed turns in a row);
- both of you drop;
- the server restarts mid-match.

A draw counts as their go, with no prize.

Resets on the admin site:
- **Reset everyone**: anyone can play again.
- **Reset one player**: by id or username.

A match in progress isn't affected by either.

## Bank accounts

The first time a player joins, they pick their bank and type their 10-digit account number. The server asks Flutterwave for the name on the account, and the player confirms it: "Prize goes to NAME · Bank ****1234".

- The account is saved on the player (`payoutAccount`, never sent to clients except masked) and **locked**. Only an admin can clear it, from the player's page.
- One bank account can't be linked to two players.
- Checks are rate-limited: 10 per player per hour, and 300 per hour overall.
- `FLW_SECRET_KEY` (v3 secret key) goes in `.env`.
  - Without it, development uses made-up test banks: every number resolves to "TEST ACCOUNT 1234", and `0000000000` is "not found".
  - Production without it refuses to check accounts.
- Flutterwave's test keys only resolve their test accounts. Use the live secret key in production.

## Prizes

A win creates a **pending payout** with:
- the prize at the time the match started;
- a copy of the bank account;
- the match.

Send the money by transfer. Then on the admin site, under Beat the Dev → Payouts, mark it **paid** with the transfer reference. The player's banner goes from "Prize pending" to "Paid".

## While waiting

Players in the queue can't quick-match or accept challenges. Playing vs Computer is fine. The Dev can't either while Beat the Dev is on. Challenges to the Dev are answered "busy", so nothing can take your next match.

If a player disconnects, they keep their place for 60 seconds. If they come back while being called, they can still accept.

## What's kept where

| | Where | After a restart |
|---|---|---|
| Settings (status, slots, prize, the Dev) | MongoDB `beatdevsettings` | kept |
| Plays, results, payouts | MongoDB `beatdevplays` | kept; a match cut off mid-way is voided |
| The queue and calls | server memory | **emptied**: players have to join again |

## Socket events

Client → server (ack `{ success, ... }`):

| Event | Ack |
|---|---|
| `btd_status` | `{ state, me, host }`, where `host` is only sent to the Dev |
| `btd_join` | `{ me }` |
| `btd_leave` | none |
| `btd_accept` | `{ matchId }`, followed by `biro_match_found` |
| `btd_next` (Dev only) | `{ username }` |

Server → client:

| Event | To | Payload |
|---|---|---|
| `btd_state` | everyone, on change | `{ live, prize, full }` |
| `btd_me` | the player | `{ status: none/waiting/called/playing, position, ahead, etaMs, calledUntil }` |
| `btd_host` | the Dev | the queue, who's being called, the match on now, slots; `null` once you're not the Dev |
| `btd_removed` | the player | `{ reason: skipped/offline/removed/ended/already_played }` |
| `btd_result` | the player, after the match | `{ matchId, result: win/loss/draw/void, prize, account, requeued }` |

Errors include:
- `BEAT_DEV_OFF`, `QUEUE_FULL`, `BANK_ACCOUNT_REQUIRED`, `ALREADY_PLAYED`, `ALREADY_IN_MATCH`, `WAITING_FOR_CHALLENGE`, `YOU_ARE_THE_DEV`, `NOT_CALLED`, `DEV_UNAVAILABLE`;
- for the Dev: `ALREADY_CALLING`, `DEV_IN_MATCH`, `QUEUE_EMPTY`, `NO_ONE_ONLINE`;
- from quick match and challenges: `IN_BEAT_DEV_QUEUE` and `HOSTING_BEAT_DEV`.

## REST

| Method + path | What |
|---|---|
| `GET /api/beatdev` | `{ live, prize, full }` (public) |
| `GET /api/beatdev/me` | `{ account, eligible, play, me }`, where `play` is their last non-void match with the payout status |
| `GET /api/beatdev/banks` | `{ banks: [{ code, name }] }` |
| `POST /api/beatdev/account/check` `{ bankCode, accountNumber }` | `{ bankName, accountName }` |
| `POST /api/beatdev/account` `{ bankCode, accountNumber }` | `201 { account }` |

Account errors:
- `409 ACCOUNT_LOCKED`, `409 ACCOUNT_IN_USE`;
- `404 ACCOUNT_NOT_FOUND`, `503 BANK_CHECK_UNAVAILABLE`;
- `400 INVALID_ACCOUNT_NUMBER` / `INVALID_BANK`;
- `429`.

The admin endpoints are in `admin-api.md`.
