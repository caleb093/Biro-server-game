import { GameSocket } from "./events";
import { on, ok, fail, toAck } from "./handler";
import { beatDev } from "../managers/beatDev";

// Beat the Dev events (managers/beatDev.ts). Players join, leave and accept when
// called; the Dev calls the next player. Bank accounts are REST (routes/beatDevRoutes.ts).

export const registerBeatDevHandlers = (socket: GameSocket) => {
    const { id: userId, username } = socket.data.user;

    on(socket, "btd_status", () =>
        ok({ state: beatDev.publicState(), me: beatDev.meView(userId), host: beatDev.isDev(userId) ? beatDev.hostView(false) : null })
    );

    on(socket, "btd_join", async () => {
        const r = await beatDev.join({ userId, username });
        return r.ok ? ok({ me: r.me }) : fail(r.error);
    });

    on(socket, "btd_leave", () => toAck(beatDev.leave(userId)));

    on(socket, "btd_accept", async () => {
        const r = await beatDev.accept(userId);
        // biro_match_found follows for both players.
        return r.ok ? ok({ matchId: r.matchId }) : fail(r.error);
    });

    on(socket, "btd_next", () => {
        const r = beatDev.next(userId);
        return r.ok ? ok({ username: r.username }) : fail(r.error);
    });
};
