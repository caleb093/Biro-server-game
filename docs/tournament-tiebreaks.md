# Tournament tie-breaks

Status: **planned, not built.** These rules apply to tournament matches only. Normal and
ranked matches keep their draws.

A tournament match must always produce a winner. Today a round can end with no winner
in two ways (see `concludeRound` in `src/managers/matchManager.ts`). Tournament matches
replace both with a rule that picks a loser.

## 1. Double knockout: the flicker loses

If both pens go off the desk, the player who made the flick loses the round, because
they sent their own pen off.

- The server already knows who flicked (`flick.seat` / `match.turn`), so this is a
  one-line change where `double_knockout` is decided.

## 2. Round clock runs out: closest to the edge loses

When the 4-minute round clock runs out, the pen nearest to falling off loses the round.

- **Measure:** take the shortest distance from either end of the pen (tip or tail) to
  the nearest desk edge. A pen hanging over the edge counts as a negative distance.
  The smaller distance loses.
- **When:** the clock is only checked while the pens are at rest (after a flick
  resolves, or when a turn times out), so the measurement is never taken mid-slide.
- **Exact tie** (within 1 unit, very unlikely): the player whose turn it was loses.
- **Show it:** the result screen should say "Time up: closest to the edge" and
  highlight the losing pen's end, so the call doesn't feel random.

## Result

With both rules in place, no round can be drawn, so a best-of-3 always finishes 2–0 or
2–1. No golden round or extra tie-break is needed.

## Integration (later)

- Add a match mode, e.g. `mode: "normal" | "ranked" | "tournament"`, set when the
  match is created.
- In `concludeRound`, when `mode === "tournament"`, swap the two draw outcomes for the
  rules above.
- Add new round-end reasons for the client, e.g. `"double_knockout_flicker"` and
  `"time_edge"`, with Pidgin copy on the result screen.
- Use the same edge measurement on the client for the "closest to the edge" highlight.
- Out of scope here: brackets, invite codes, the results page, and prizes.
