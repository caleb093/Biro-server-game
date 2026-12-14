# Challenge flow

A challenge is a direct invite from one player to another. The code is in `src/sockets/challenge.socket.ts` (send, accept, decline, cancel) and `src/managers/challengeHolds.ts` (holds).

## Sending

- The challenger picks their biro when sending. It's locked in, so they skip the setup screen when the match starts.
- Challenges are saved in the database, so an offline player sees them next time. They expire after **24 hours**.
- Only **one pending challenge per pair** of players is allowed.
- A player can have at most **10 unanswered challenges** out at once (`MAX_OUTGOING_CHALLENGES`). A slot frees up when one is accepted, declined, cancelled or expires.
- The challenged player gets a toast ("⚔️ Alice challenged you!"), even mid-match, and a red count on the ⚔️ Challenges button.

## Accepting

| Situation when you accept | What happens |
|---|---|
| Both players free | The match starts immediately |
| You're in a match | Fails: "You're already in a match." Accept after your match ends |
| Challenger is offline | Fails: "They aren't online right now." The challenge stays pending |
| Challenger is in a match | **Hold** (see below) |
| Challenger already has a hold with someone else | Fails: "They're in another match right now." The challenge stays pending |

Accepting removes both players from the quick-match queue.

## Holds (the challenger is busy)

1. **You** see "please hold, they're in another match" with a Decline button. **The challenger** sees nothing during their match.
2. When the challenger's match ends, both of you see a **5-second countdown**, then the match starts by itself.
3. If you decline while waiting, the challenger's "declined" message is held back until their match ends.
4. If either player goes offline, the hold ends and the challenge goes back to pending.

While on a hold, either player is "reserved": they can't quick match or accept other challenges. Each player can be in at most one hold.

## Multiple challenges

- **Received:** several people can each challenge you. You accept one, and the rest stay pending until you decline them, they cancel, or they expire.
- **Sent:** whoever accepts first plays first. Example: Alice challenges Bob, Carol and Dave.
  1. Bob accepts, and Alice vs Bob starts.
  2. Carol accepts during that match, so she gets a hold. Alice vs Carol starts when the first match ends.
  3. Dave accepts while Carol is waiting. He gets "They're in another match right now", and his challenge stays pending.
