import { ArchetypeId } from "./archetypes";
import { SkinId } from "./skins";
import { TrailId } from "./trails";
import { Pen, Seat } from "./physics";
import { MatchEndReason } from "../models/matchSchema";

// What a player brings to a match: a biro, plus looks that never change the physics.
export interface Loadout {
    archetype: ArchetypeId;
    skin: SkinId | null;   // null = the biro's default look
    trail: TrailId | null; // null = no trail
}

// Phases of a live match:
//   setup      — both players pick a biro (countdown; defaults applied on expiry)
//   aim        — `turn` player may flick (turn countdown)
//   settling   — a flick was simulated; clients are playing it back
//   round-over — round decided; short intermission before the next placement
//   complete   — match over (the match is removed from memory right after)
// Where a match came from. "beatdev" = Beat the Dev (managers/beatDev.ts): unrated, no coins.
export type MatchSource = "matchmaking" | "challenge" | "rematch" | "beatdev";

export type BiroPhase = "setup" | "aim" | "settling" | "round-over" | "complete";

export interface BiroPlayer {
    userId: string;
    username: string;
    seat: Seat;
    archetype: ArchetypeId | null;
    skin: SkinId | null;         // null = the biro's default look
    trail: TrailId | null;       // null = no trail
    ready: boolean;              // setup submitted
    missedTurns: number;         // consecutive turn timeouts (AFK detection)
    disconnectedAt: number | null;
    reconnectBy: number | null;  // grace deadline while disconnected

    // runtime only — never sent to clients
    graceTimer?: NodeJS.Timeout;
}

export interface BiroMatch {
    id: string;
    source: MatchSource;
    createdAt: number;
    status: "active" | "complete";
    phase: BiroPhase;

    players: [BiroPlayer, BiroPlayer]; // index 0 = seat 1, index 1 = seat 2
    round: number;
    scores: { p1: number; p2: number };
    turn: Seat;                  // whose flick it is (or was, while settling)
    flicks: number;              // flicks played so far, all rounds (0 = ended before anyone flicked)
    pens: Pen[];                 // authoritative board; empty during setup

    phaseEndsAt: number | null;  // deadline of the current phase (setup / turn / playback / intermission)
    roundEndsAt: number | null;  // per-round clock; drawn round when it runs out
    pendingOutcome: { winnerSeat: Seat | null; reason: RoundEndReason } | null; // decided while settling

    endReason?: MatchEndReason;
    winnerSeat?: Seat | null;    // set when it completes (null = draw), before the completion listeners run

    // runtime only — never sent to clients
    phaseTimer?: NodeJS.Timeout;
}

export type RoundEndReason = "knockout" | "double_knockout" | "time";
