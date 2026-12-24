# Admin API

REST endpoints under `/api/admin` for the admin site. Code: `src/routes/adminRoutes.ts`,
`src/controllers/admin/`, `src/services/moderation.ts`.

## Setup

1. Allow the admin site's origin: `ADMIN_ORIGIN=https://admin.example.com`. Several origins can be
   given, separated by commas. It defaults to `http://localhost:3001` in development.
2. Open the admin site and sign up with an email and password. The first sign-up is the admin;
   sign-up closes after that. Do this as soon as the server is deployed, before anyone else finds it.
3. Optional: `ADMIN_JWT_EXPIRES_IN` sets how long a login lasts (default `12h`).

Admin accounts (`admins` collection, `src/models/adminSchema.ts`) are separate from game accounts.
Emails aren't verified. From the server folder:
- `npm run admin -- list` shows the admin accounts.
- `npm run admin -- remove <email>` deletes one. Their session stops working at once, and with
  no admins left, sign-up opens again. That's also the way back in after a forgotten password.
- The script uses `MONGO_URI`, the same database as the server. On Render, run it from the
  service's shell.

## Auth

`GET /api/admin/signup` returns `{ open }`: `true` while there are no admins. The site shows the
sign-up form then, and the login form after.

`POST /api/admin/signup` with `{ email, password }` (password 8–128 characters).
- Success: `201 { token, admin: { id, email } }`.
- `403 SIGNUP_CLOSED` once an admin exists. If several sign-ups arrive at the same moment, only one wins.
- 10 attempts per 15 minutes per IP.

`POST /api/admin/login` with `{ email, password }`. The email is matched in any case.
- Success: `{ token, admin: { id, email } }`.
- Any failure: `401 { code: "INVALID_LOGIN" }`, the same answer whether the email or the password was wrong.
- 5 failures for one email from one IP, or 20 from anywhere, pause logins for 15 minutes (`429`).
  30 attempts per 15 minutes per IP in total.

Every other endpoint needs `Authorization: Bearer <token>`.
- Player tokens don't work here, and admin tokens don't work in the game.
- The account is re-checked on every request.
- `401 NO_TOKEN` / `BAD_TOKEN` (missing or expired): send the admin to the login page.
- `403 NOT_ADMIN`: the admin account was removed.

`GET /api/admin/me` returns `{ admin }`. Use it to check the session on page load.

## Conventions

- **Players** can be given by id or username (any case) wherever an endpoint takes one: `:ref`, `?user=`, `?target=`. **Admins** (`?admin=`) by id or email.
- **Admins on records** (`ban.by`, a coin change's `by`, an audit entry's `admin`) are `{ id, email }`. `email` is `null` if that admin account was removed.
- **Errors** are `{ message, code }`, for example `400 BAD_REQUEST` or `404 USER_NOT_FOUND`.
- **Lists marked "cursor"** are newest first. Pass the response's `nextCursor` as `?before=` for the next page; `null` means there are no more. `?limit=` is 1–100, default 50.
- **Days** are Nigerian time (WAT, UTC+1). "Today" starts at midnight WAT.
- **Live data** is from server memory. Times there are epoch milliseconds; use `serverTime` for countdowns.

## Endpoints

| Method + path | What |
|---|---|
| `GET /dashboard` | Headline numbers |
| `GET /stats/daily?days=30` | Per-day series for charts |
| `GET /stats/loadouts?days=30` | Biro, skin and trail use and biro win rates |
| `GET /live` | What's happening right now |
| `GET /users` | Search and list players |
| `GET /users/:ref` | One player's profile |
| `POST /users/:ref/ban` | Ban a player |
| `POST /users/:ref/unban` | Lift a ban |
| `POST /users/:ref/coins` | Add or take coins |
| `GET /matches` | Finished matches (cursor) |
| `GET /matches/:matchId` | One finished match |
| `GET /coins` | Coin history (cursor) |
| `GET /audit` | Admin action log (cursor) |
| `DELETE /users/:ref/payout-account` | Clear a player's bank account |
| `GET /beatdev` | Beat the Dev: status, queue, pending payouts |
| `POST /beatdev/start` | Turn it on |
| `POST /beatdev/reopen` | Open again (new batch) |
| `POST /beatdev/close` | No new players; the queue still plays |
| `POST /beatdev/end` | Turn it off now |
| `POST /beatdev/dev` | Set the Dev's game account |
| `DELETE /beatdev/queue/:userId` | Remove someone from the queue |
| `POST /beatdev/reset` | Let everyone, or one player, play again |
| `GET /beatdev/plays` | Matches against the Dev (cursor) |
| `POST /beatdev/plays/:id/paid` | Mark a prize paid |

### `GET /dashboard`

```jsonc
{
  "generatedAt": "…",
  "live":    { "online": 12, "inMatch": 4, "matches": 2, "searching": 1 },
  "users":   { "total": 830, "banned": 2, "newToday": 14, "new7Days": 96, "active24h": 120, "active7Days": 410 },
  "matches": { "today": 210, "last7Days": 1490 },
  "coins": {
    "held": 182000,
    "today":     { "earned": 6100, "spent": 4800, "adjusted": 0 },
    "last7Days": { "earned": 41000, "spent": 30200, "adjusted": 500 }
  }
}
```

- `active24h` / `active7Days`: had the game open in the last 24 hours / 7 days (uses `lastSeenAt`, plus anyone online now).
- `last7Days` covers today plus the 6 days before.
- Coins:
  - `held`: every player's balance added up;
  - `earned`: from matches;
  - `spent`: on biros, skins and trails;
  - `adjusted`: the net of admin changes.

### `GET /stats/daily?days=30`

`days` is 1–90 and includes today. Returns `{ days: [...] }`, oldest first, with every day present (zeros included):

```jsonc
{ "day": "2026-12-21", "signups": 14, "matches": 210, "players": 95, "coinsEarned": 6100, "coinsSpent": 4800, "coinsAdjusted": 0 }
```

`players` is the number of different players who played a match that day.

### `GET /stats/loadouts?days=30`

`days` is 1–365; `0` means all time. Abandoned matches are left out. A forfeit or disconnect counts as a win or loss.

```jsonc
{
  "days": 30, "matches": 1490,
  "biros":  [{ "id": "lucky", "picks": 900, "pickRate": 0.31, "wins": 430, "losses": 410, "draws": 60, "winRate": 0.478 }, …],
  "skins":  [{ "id": "racer-slush", "picks": 40 }, …],
  "trails": [{ "id": "ink-spill", "picks": 25 }, …],
  "looksRecorded": 2900
}
```

- `pickRate` is the share of player-matches with a biro. A match forfeited during biro selection has none.
- `winRate` is wins / picks, or `null` if the biro was never picked.
- `looksRecorded` is the number of player-matches that saved a skin and trail. Matches from before that was added don't have them, so compare skin and trail picks against this number.
- Mirror matches (same biro on both sides) pull win rates towards 50%.

### `GET /live`

Poll every few seconds.

```jsonc
{
  "serverTime": 1797876724909,
  "online":  { "count": 12, "players": [{ "userId", "username", "rating", "inMatch", "searching" }] },
  "matches": [{ "matchId", "source", "phase", "round", "scores", "turn", "flicks", "startedAt", "phaseEndsAt", "roundEndsAt",
                "players": [{ "userId", "username", "seat", "archetype", "skin", "trail", "ready", "connected", "reconnectBy", "missedTurns" }] }],
  "queue":   { "searching": [{ "userId", "username", "rating", "waitedMs", "range" }], "loading": 0 },
  "rematchOffers":  [{ "matchId", "expiresAt", "players": [{ "userId", "username", "requested" }] }],
  "challengeHolds": [{ "challengeId", "challenger": { "userId", "username" }, "challengee": { … }, "startsAt" }]
}
```

- `online.players` lists at most 500 players; `count` is always exact.
- Queue `range` is how far apart ratings may be; `null` means anyone.
- A hold's `startsAt: null` means it's waiting for the challenger's match to end.

### `GET /users`

| Param | Values |
|---|---|
| `q` | an id, an exact email, or the start of a username |
| `filter` | `banned` / `online` |
| `sort` | `new` (default) / `lastSeen` / `rating` / `coins` |
| `page`, `limit` | page numbers start at 1 |

Returns `{ users, total, page, limit }`. Each row:

```jsonc
{ "id", "username", "banned", "rating", "ratedGames", "ranked",
  "stats": { "played", "wins", "losses", "draws" }, "coins", "createdAt", "lastSeenAt",
  "online", "inMatch", "searching" }
```

### `GET /users/:ref`

Returns `{ user }`: the row above, plus:
- `email`;
- `ratingDetail` (`value`, `rd`, `vol`, `games`, `ratedAt`);
- `rank` (`null` if not on the leaderboard) and `gamesToRank`;
- `ownedBiros`, `ownedSkins`, `ownedTrails`;
- `bonusDay`;
- `ban` (`{ at, reason, by: { id, email } }` or `null`);
- `liveMatchId`;
- `payoutAccount` (`{ bankCode, bankName, accountNumber, accountName, verifiedAt }` or `null`): where Beat the Dev prizes go;
- `beatDevEligible`: whether they still have their Beat the Dev go;
- `updatedAt`.

For their match history use `GET /matches?user=:ref`; for their coins, `GET /coins?user=:ref`.

### `POST /users/:ref/ban` `{ reason }`

`reason` is 3–200 characters. Returns `{ user, forfeitedMatchId }`.

When a player is banned, straight away:
- their live match is forfeited, so the opponent wins and it's rated as usual;
- they're taken out of the matchmaking queue and the Beat the Dev queue;
- their sockets are closed, which also ends rematch offers and held challenges;
- their pending challenges are deleted.

After that, while banned:
- logging in returns `403 BANNED` with "This account has been banned.";
- their API calls return `403 BANNED`;
- sockets are refused with the error `BANNED`;
- they're off the leaderboard.

Errors: `409 ALREADY_BANNED`.

### `POST /users/:ref/unban` `{ reason? }`

Returns `{ user }`. `409 NOT_BANNED` if they aren't banned.

### `POST /users/:ref/coins` `{ amount, note }`

- `amount` is a whole number: + adds coins, − takes them. At most 100,000 either way, and never 0.
- `note` (3–200 characters) says why.
- Returns `{ coins }`, the new balance.
- Coins never go below 0: `400 NOT_ENOUGH_COINS { coins }`.
- The change is logged in the coin history as type `admin`, with `by` and `note`.
- Disable the button while the request runs. Two clicks are two changes.

### `GET /matches?user=&source=&endReason=&before=&limit=`

- `source`: `matchmaking` / `challenge` / `rematch` / `beatdev`. Beat the Dev matches are unrated: `result` is set, but ratings and coins are `null`.
- `endReason`: `normal` / `forfeit` / `disconnect` / `afk` / `abandoned`.

Returns `{ matches, nextCursor }`. Each match:

```jsonc
{ "matchId", "source", "endReason", "startedAt", "endedAt", "durationMs", "rounds", "scores",
  "winner": { "userId", "username" } | null,
  "players": [{ "userId", "username", "seat", "archetype", "skin", "trail", "result", "ratingBefore", "ratingAfter" }] }
```

- `result` is `win`, `loss` or `draw`; it's `null` for abandoned matches, which aren't counted.
- Ratings are rounded, or `null` when not saved.
- `skin` / `trail`: `null` means the default look or no trail. They're missing altogether on matches from before they were saved.

### `GET /matches/:matchId`

Returns `{ match }`: the same fields, plus for each player:
- the full ratings (`{ value, rd, vol }`);
- `coins: { earned, bonus, balance }`, or `null` if they got none.

### `GET /coins?user=&type=&before=&limit=`

`type`: `match` / `biro` / `skin` / `trail` / `admin`. Returns `{ transactions, nextCursor }`. Each transaction:

```jsonc
{ "id", "user": { "id", "username" }, "type", "amount", "balance", "matchId", "bonus", "item", "by": { "id", "email" } | null, "note", "createdAt" }
```

### `GET /audit?admin=&target=&action=&before=&limit=`

`admin`: id or email. `action`: `signup` / `login` / `ban` / `unban` / `coins`, or a Beat the Dev action (below). Returns `{ entries, nextCursor }`. Each entry:

```jsonc
{ "id", "admin": { "id", "email" }, "action", "target": { "id", "username" } | null, "details", "ip", "createdAt" }
```

`details` by action:
- `ban`: `{ reason, forfeitedMatchId }`;
- `unban`: `{ reason }` or `null`;
- `coins`: `{ amount, balance, note }`;
- `beatdev_on` / `beatdev_reopen`: `{ slots, prize }`;
- `beatdev_close`: `{ waiting }`;
- `beatdev_off`: `{ removed }`;
- `beatdev_dev`: none (the target is the Dev's account);
- `beatdev_remove`: none (the target is who was removed);
- `beatdev_reset`: `{ reset, everyone }` (target set when it was one player);
- `beatdev_paid`: `{ amount, reference, playId }`;
- `bank_clear`: `{ bankName, last4, accountName }`.

### `DELETE /users/:ref/payout-account`

Clears their saved bank account so they can add another. Past plays keep the account they used, and that account still can't have a second go. Returns `{ cleared: true }`; `409 NO_ACCOUNT` if there's none.

## Beat the Dev

How it works: `beat-the-dev.md`.

### `GET /beatdev`

Returns `{ beatDev }`:

```jsonc
{ "status": "off" | "live" | "closing", "slots", "prize", "used", "played", "batchStartedAt",
  "dev": { "userId", "username", "online" } | null,
  "queue": [{ "userId", "username", "joinedAt", "online", "called", "account": { "bankName", "accountName", "last4" } }],
  "calling": { "userId", "username", "until" } | null,
  "playing": { "matchId", "userId", "username", "startedAt" } | null,
  "avgMatchMs", "pendingPayouts": { "count", "amount" } }
```

- `used` is the slots taken: waiting + playing + played this batch.
- `played` is matches started this batch, not counting void ones.
- Times are epoch ms, except `batchStartedAt`.

### `POST /beatdev/start` `{ slots, prize }` and `POST /beatdev/reopen` `{ slots, prize }`

- `slots`: 1–500.
- `prize`: whole naira, 1–10,000,000.
- Start needs the Dev's account set (`409 NO_DEV_ACCOUNT`) and Beat the Dev off (`409 ALREADY_ON`).
- Reopen starts a new batch while it's on (`409 NOT_ON`).
- Both return `{ beatDev }`.

### `POST /beatdev/close` and `POST /beatdev/end`

- Close stops new players. The queue still gets played, then it switches off by itself. `409 NOT_LIVE` if it isn't taking players.
- End switches off now and sends everyone waiting away, and they keep their go. Returns `{ beatDev, removed }`. `409 NOT_ON`.

### `POST /beatdev/dev` `{ user }`

`user` is a player id or username. Errors:
- `404 USER_NOT_FOUND`;
- `409 BANNED`;
- `409 DEV_BUSY` while the Dev is calling or playing someone.

If the new Dev is in the queue, they're removed from it.

### `DELETE /beatdev/queue/:userId`

Frees their slot; they keep their go. Errors: `404 NOT_IN_QUEUE`, `409 ALREADY_IN_MATCH`.

### `POST /beatdev/reset` `{ user? }`

- Without `user`, everyone may play again.
- With `user` (id or username), just that player may.
- A match in progress still counts.
- Returns `{ reset }`, the number of plays that stopped counting.

### `GET /beatdev/plays?user=&result=&payout=&before=&limit=`

- `result`: `playing` / `win` / `loss` / `draw` / `void`.
- `payout`: `pending` / `paid`, which means wins only.

Returns `{ plays, nextCursor }`, newest first. Each play:

```jsonc
{ "id", "user": { "id", "username" }, "bank": { "bankCode", "bankName", "accountNumber", "accountName" },
  "prize", "matchId", "result", "endReason", "scores": { "player", "dev" } | null, "counts", "resetAt",
  "payout": { "amount", "status", "reference", "paidAt", "paidBy": { "id", "email" } | null } | null,
  "startedAt", "endedAt" }
```

`counts: false` means it no longer uses up their go: it was void, or it was reset.

### `POST /beatdev/plays/:id/paid` `{ reference }`

`reference` is the transfer reference, 2–100 characters. Returns `{ play }`. Errors:
- `404 PLAY_NOT_FOUND`;
- `409 NOT_A_WIN`;
- `409 ALREADY_PAID`.

## Notes

- **History:** the audit log and the coin history are written right after the action and retried on a database blip. A record is lost only if the server dies at that moment; the action itself stands.
- **Speed:** the user list's `rating` and `coins` sorts, "coins held", and leaderboard counts (which now leave banned players out) read every user document. That's fine for thousands of players. Add indexes if it gets slow.
- **Not built yet:**
  - suspensions with an end date (bans last until lifted);
  - flags and notes on players;
  - ending a stuck live match;
  - tournaments.
- **Game client:** it doesn't show a ban message yet. Login shows the `message`, but a banned player who is already signed in just gets failing requests and a refused socket (`BANNED`).
