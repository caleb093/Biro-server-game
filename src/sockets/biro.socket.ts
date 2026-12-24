import { GameSocket } from "./events";
import { on, ok, fail, toAck, isObject, isNonEmptyString, isVec2 } from "./handler";
import { matchManager } from "../managers/matchManager";
import { matchmaker } from "../managers/matchmaker";
import { challengeHolds } from "../managers/challengeHolds";
import { rematches } from "../managers/rematches";
import { beatDev } from "../managers/beatDev";
import { isArchetypeId } from "../game/archetypes";
import { checkLoadout } from "../services/shop";
import { isSkinId } from "../game/skins";
import { isTrailId } from "../game/trails";

// Biro matchmaking + gameplay events. Handlers only validate the payload shape
// and identify the caller (always from the authenticated socket, never from the
// payload); all game rules are enforced in matchManager.

export const registerBiroHandlers = (socket: GameSocket) => {
    const { id: userId, username } = socket.data.user;

    on(socket, "biro_find_match", async () => {
        // Waiting on (or for) a held challenge — that match starts on its own.
        if (challengeHolds.isReserved(userId)) return fail("WAITING_FOR_CHALLENGE");
        // In the Beat the Dev queue (or hosting it).
        const busy = beatDev.busyReason(userId);
        if (busy) return fail(busy);
        rematches.leave(userId); // a new opponent instead of a rematch
        const r = await matchmaker.join({ userId, username });
        if (!r.ok) return fail(r.error);
        // When paired, biro_match_found is emitted to both players.
        return ok({ searching: r.searching, matchId: r.matchId ?? null });
    });

    on(socket, "biro_cancel_search", () => {
        return ok({ wasSearching: matchmaker.leave(userId) });
    });

    // Current match snapshot (e.g. the game page mounted after the socket was
    // already connected, so it missed biro_resume).
    on(socket, "biro_get_state", () => {
        return ok({ match: matchManager.viewForUser(userId), searching: matchmaker.isQueued(userId) });
    });

    on(socket, "biro_submit_setup", async (payload) => {
        if (!isObject(payload) || !isNonEmptyString(payload.matchId)) return fail("MATCH_ID_REQUIRED");
        if (!isArchetypeId(payload.archetype)) return fail("INVALID_ARCHETYPE");
        const skin = payload.skin ?? null;
        if (skin !== null && !isSkinId(skin)) return fail("INVALID_SKIN");
        const trail = payload.trail ?? null;
        if (trail !== null && !isTrailId(trail)) return fail("INVALID_TRAIL");
        const loadout = { archetype: payload.archetype, skin, trail };
        const locked = await checkLoadout(userId, loadout);
        if (locked) return fail(locked);
        return toAck(matchManager.submitSetup(payload.matchId, userId, loadout));
    });

    on(socket, "biro_flick", (payload) => {
        if (!isObject(payload) || !isNonEmptyString(payload.matchId)) return fail("MATCH_ID_REQUIRED");
        if (!isVec2(payload.contact) || !isVec2(payload.drag)) return fail("INVALID_FLICK");
        // The resolved flick is broadcast to the room via biro_flick_resolved.
        return toAck(matchManager.flick(payload.matchId, userId, payload.contact, payload.drag));
    });

    on(socket, "biro_forfeit", (payload) => {
        if (!isObject(payload) || !isNonEmptyString(payload.matchId)) return fail("MATCH_ID_REQUIRED");
        return toAck(matchManager.forfeit(payload.matchId, userId));
    });

    // After a match: both press Rematch → biro_match_found for the new match.
    on(socket, "biro_rematch_request", (payload) => {
        if (!isObject(payload) || !isNonEmptyString(payload.matchId)) return fail("MATCH_ID_REQUIRED");
        const r = rematches.request(payload.matchId, userId);
        return r.ok ? ok({ started: r.started }) : fail(r.error);
    });

    on(socket, "biro_rematch_decline", (payload) => {
        if (!isObject(payload) || !isNonEmptyString(payload.matchId)) return fail("MATCH_ID_REQUIRED");
        return toAck(rematches.decline(payload.matchId, userId));
    });
};
