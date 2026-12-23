// Runs a follow-up write that's history only (the coin history, last seen, a match's
// rating after), retrying a short database blip a couple of times. Never throws: a
// failure is logged instead of failing what the player actually did (a purchase, a
// match result), which has already been saved by then.

const RETRY_DELAYS_MS = [1_000, 5_000];

export async function bestEffort(label: string, write: () => Promise<unknown>): Promise<void> {
    for (let attempt = 0; ; attempt++) {
        try {
            await write();
            return;
        } catch (err: any) {
            if (attempt >= RETRY_DELAYS_MS.length) {
                console.error(`[history] ${label} failed:`, err?.message ?? err);
                return;
            }
            await new Promise((r) => setTimeout(r, RETRY_DELAYS_MS[attempt]));
        }
    }
}
