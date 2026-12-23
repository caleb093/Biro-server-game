# History data (for the admin site)

Saved from now on so the admin site has history to show. Older records don't have
these fields, because they can't be filled in after the fact.

## Last seen: `users.lastSeenAt`

- Stamped when a player comes online (first socket connects) and when they go offline
  (last socket closes). So it's never more than one session out.
- Whether they're online right now comes from memory (`presence.isOnline`), not this field.
- `null` = not seen since this was added.
- Indexed, for queries like "active in the last 7 days".
- Code: `src/services/lastSeen.ts`, called from `src/sockets/index.ts`.

## Coin history: `cointransactions` collection

One record per coins earned or spent. The balance itself still lives on the user
(`users.coins`); this is history only.

| Field | Meaning |
|---|---|
| `user` | the player |
| `type` | `match` (coins from an online match), `biro` / `skin` / `trail` (bought one), or `admin` (an admin added or took coins) |
| `amount` | + earned, − spent |
| `balance` | the player's coins right after |
| `matchId`, `bonus` | `match` only: which match, and the first-win-of-the-day part of `amount` |
| `item` | purchases only: the id bought |
| `by`, `note` | `admin` only: which admin (an id in `admins`), and why |
| `createdAt` | when |

- Matches that earn 0 coins aren't logged.
- One record per player per match (unique index), so a retried result write never logs twice.
- Code: model `src/models/coinTransactionSchema.ts`, writer `src/services/coinHistory.ts`.

## Match records: skin, trail, rating after

Each player in a `matches` record now also has:

- `skin`, `trail`: what they played with (`null` = default look / no trail).
- `ratingAfter`: their rating once the match counted (same shape as `ratingBefore`). It's not
  set on abandoned matches, which aren't rated.

## Reliability

The coin history, last seen and `ratingAfter` are written after the real change (the
purchase, the result) has been saved. Each is retried a couple of times on a database
error and never fails what the player did (`src/utils/bestEffort.ts`). If the server dies
in that instant, the record can be missing, but the balance and the rating stay correct.
