import User from "../models/userSchema";
import { bestEffort } from "../utils/bestEffort";

// When each player last had the game open (users.lastSeenAt), for the admin site.
// Stamped when they come online and again when they go offline, so it's never more
// than one session out; whether they're online right now is presence.isOnline().
// Fire-and-forget: a failed write only loses a timestamp.
export function touchLastSeen(userId: string): void {
    void bestEffort(`last seen for ${userId}`, () => User.updateOne({ _id: userId }, { $set: { lastSeenAt: new Date() } }));
}
