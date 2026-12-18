# Rematch

After an online match, both players can press **Rematch** on the result card to play each other again. The code is in `src/managers/rematches.ts`; the socket handlers are in `src/sockets/biro.socket.ts`.

## When an offer opens

When a match ends, the server opens an offer for both players, but only if all of these are true:

- the match was played to the end (`endReason` `"normal"`) or ended on an idle loss (`"afk"`); there is no offer after a forfeit or a disconnect;
- both players are online;
- neither player is in another match or reserved by a held challenge.

The offer lives **in server memory only**, for **30 seconds** (`REMATCH_WINDOW_MS`). The finished match is already gone from `matchManager`. When the offer starts, closes or expires, the server deletes it.

## Starting

The first player to press Rematch is waiting; the offer starts when the second player presses it. Then the server:

- creates a new match with the **same loadouts** (biro, skin, trail) as the last one. Both players are preset, so there is no biro selection: `biro_match_found` already has round 1 in the aim phase;
- gives seat 1 to the **loser** of the last match, so they flick first. After a draw, the player who went second last time goes first;
- saves the match with source `"rematch"`;
- takes both players out of the matchmaking queue.

Rating and coins work the same as in any other match. There are no limits on rematch farming yet.

## Closing

| Reason | What causes it |
|---|---|
| `declined` | a player pressed Cancel, left the result card (Main Menu), pressed "Find new match", or accepted a challenge |
| `offline` | a player's last socket disconnected |
| `busy` | a player ended up in another match (for example, a held challenge started) |
| `expired` | 30 s passed without both players pressing Rematch |

`by` is the seat of the player who caused it (`null` for `expired`).

## Events

| Event | Direction | Payload / ack |
|---|---|---|
| `biro_rematch_request` | client → server | `{ matchId }` (the finished match) · ack `{ started }`. `true` means you were the second to ask and the match is starting |
| `biro_rematch_decline` | client → server | `{ matchId }` · plain ack. Closes the offer for both players. Does nothing if the offer is already closed |
| `biro_rematch` | server → both players | `RematchView`, sent when the offer opens, when someone presses Rematch, and when it closes |

```ts
interface RematchView {
    matchId: string;                    // the finished match
    expiresAt: number;                  // server ms
    requested: Seat[];                  // seats (in the finished match) that pressed Rematch
    closed: "declined" | "offline" | "busy" | "expired" | null; // null = still open
    by: Seat | null;                    // who closed it
}
```

When the offer starts, no `biro_rematch` close event is sent; `biro_match_found` arrives instead.

Errors: `REMATCH_UNAVAILABLE` (the offer has already closed or expired), `NOT_IN_MATCH` (you weren't in that match).

## Client

- The result card shows a **Rematch** button with a countdown pill ("27s") and a bar that drains along its bottom edge (`components/pen-fight/rematch-button.tsx`).
- After you press it, the button says "Waiting…" and the note says "Waiting for {name} to accept", with a **Cancel** link.
- When the other player has pressed it, the button says **Accept rematch** and has a pulsing halo; the note says "{name} wants a rematch!".
- When the offer closes, the button greys out and the note explains why: "{name} no wan rematch", "{name} don comot", "{name} don enter another match" or "Rematch time don pass".
- "Find new match" and "Main Menu" both decline the offer first.
- vs Computer: the old "Play Again" button is now called "Rematch". It works as before.

## Later

- Caps on rating and coins for repeated rematches against the same opponent.
