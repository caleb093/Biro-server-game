// One-off: give every player a rating from the online matches they've already
// played, so the leaderboard isn't empty the day ratings go live.
//
//   npm run backfill:ratings              → dry run: shows the would-be top 10, writes nothing
//   npm run backfill:ratings -- --write   → saves the ratings, swaps the old wins index for the rating one
//
// It replays the whole match history, oldest first, through the same maths as
// live matches (game/rating.ts), and rebuilds every rating from scratch. So it's
// safe to run again — and if a match happens to finish while it's writing, a
// second run puts that match back in.

import mongoose from "mongoose";
import { env } from "../config/env";
import { Match } from "../models/matchSchema";
import User from "../models/userSchema";
import { NEW_PLAYER_RATING, PlayerRating, RANKED_MIN_GAMES, rateMatch } from "../game/rating";

const WRITE_BATCH = 500;

async function main() {
    const write = process.argv.includes("--write");
    await mongoose.connect(env.mongoUri);

    const ratings = new Map<string, PlayerRating>();
    const ratingFor = (userId: string) => ratings.get(userId) ?? NEW_PLAYER_RATING;
    let replayed = 0;

    const history = Match.find({ endReason: { $ne: "abandoned" } })
        .sort({ endedAt: 1 })
        .select({ players: 1, winner: 1, endedAt: 1 })
        .lean()
        .cursor();
    for await (const m of history) {
        if (m.players.length !== 2) continue;
        const [a, b] = m.players.map((p) => p.user.toString());
        const winner = m.winner ? m.winner.toString() : null;
        const scoreA = winner === null ? 0.5 : winner === a ? 1 : 0;
        const before = { a: ratingFor(a), b: ratingFor(b) }; // both rated against the other's pre-match rating
        ratings.set(a, rateMatch(before.a, before.b, scoreA, m.endedAt));
        ratings.set(b, rateMatch(before.b, before.a, 1 - scoreA, m.endedAt));
        replayed++;
    }

    const ranked = [...ratings.entries()]
        .filter(([, r]) => r.games >= RANKED_MIN_GAMES)
        .sort(([, x], [, y]) => y.value - x.value);
    const top = ranked.slice(0, 10);
    const names = new Map(
        (await User.find({ _id: { $in: top.map(([id]) => id) } }).select({ username: 1 }).lean()).map((u) => [u._id.toString(), u.username])
    );

    console.log(`Replayed ${replayed} matches → ${ratings.size} players rated, ${ranked.length} ranked (≥ ${RANKED_MIN_GAMES} matches).`);
    top.forEach(([id, r], i) => {
        console.log(`  #${i + 1}  ${(names.get(id) ?? id).padEnd(20)} ${Math.round(r.value)}  (±${Math.round(2 * r.rd)}, ${r.games} matches)`);
    });

    if (!write) {
        console.log("\nDry run — nothing saved. Run again with --write to save these ratings.");
    } else {
        const updates = [...ratings.entries()].map(([id, rating]) => ({
            updateOne: { filter: { _id: id }, update: { $set: { rating } } },
        }));
        for (let i = 0; i < updates.length; i += WRITE_BATCH) {
            await User.bulkWrite(updates.slice(i, i + WRITE_BATCH), { ordered: false });
        }
        console.log(`\nSaved ${updates.length} ratings.`);

        // The leaderboard used to be read through a wins index called "leaderboard".
        try {
            await User.collection.dropIndex("leaderboard");
            console.log('Dropped the old wins index ("leaderboard").');
        } catch (err: any) {
            if (err?.codeName !== "IndexNotFound") throw err;
        }
        await User.createIndexes();
        console.log('Rating index ("leaderboard_rating") is in place.');
    }

    await mongoose.disconnect();
}

main().catch(async (err) => {
    console.error(err);
    await mongoose.disconnect().catch(() => {});
    process.exit(1);
});
