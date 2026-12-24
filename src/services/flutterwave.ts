import { env } from "../config/env";

// Flutterwave (v3), only for checking bank accounts for Beat the Dev prizes: the
// list of Nigerian banks, and the name on an account number. Prizes themselves
// are sent by hand (see docs/beat-the-dev.md).
//
// Without FLW_SECRET_KEY, development uses a few made-up banks and names every
// account "TEST ACCOUNT 1234" (0000000000 is "not found"), so the flow can be
// tried without real accounts. Production without a key refuses to check.

const BASE = "https://api.flutterwave.com/v3";
const TIMEOUT_MS = 10_000;
const BANKS_CACHE_MS = 24 * 60 * 60_000;

export interface Bank {
    code: string;
    name: string;
}

export type BankCheck = { ok: true; accountName: string } | { ok: false; error: "ACCOUNT_NOT_FOUND" | "BANK_CHECK_UNAVAILABLE" };

const fake = !env.flwSecretKey && !env.isProduction;
if (fake) console.warn("⚠️  FLW_SECRET_KEY not set — Beat the Dev bank checks use made-up test banks.");

const FAKE_BANKS: Bank[] = [
    { code: "044", name: "Access Bank (test)" },
    { code: "058", name: "GTBank (test)" },
    { code: "057", name: "Zenith Bank (test)" },
    { code: "999992", name: "OPay (test)" },
];

async function call(path: string, init?: RequestInit): Promise<{ status: number; body: any }> {
    const res = await fetch(`${BASE}${path}`, {
        ...init,
        headers: { Authorization: `Bearer ${env.flwSecretKey}`, "Content-Type": "application/json" },
        signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    const body = await res.json().catch(() => null);
    return { status: res.status, body };
}

let banksCache: { at: number; banks: Bank[] } | null = null;

// Nigerian banks, by name. Cached for a day. Throws if Flutterwave can't be reached
// and there's nothing cached.
export async function listBanks(): Promise<Bank[]> {
    if (fake) return FAKE_BANKS;
    if (banksCache && Date.now() - banksCache.at < BANKS_CACHE_MS) return banksCache.banks;
    if (!env.flwSecretKey) throw new Error("FLW_SECRET_KEY is not set");

    try {
        const { status, body } = await call("/banks/NG");
        if (status !== 200 || body?.status !== "success" || !Array.isArray(body.data)) {
            throw new Error(`banks list: HTTP ${status} ${body?.message ?? ""}`);
        }
        const byCode = new Map<string, Bank>();
        for (const b of body.data) {
            if (typeof b?.code === "string" && typeof b?.name === "string" && !byCode.has(b.code)) {
                byCode.set(b.code, { code: b.code, name: b.name.trim() });
            }
        }
        const banks = [...byCode.values()].sort((a, b) => a.name.localeCompare(b.name));
        banksCache = { at: Date.now(), banks };
        return banks;
    } catch (err) {
        if (banksCache) return banksCache.banks; // stale beats nothing
        throw err;
    }
}

// The name on an account. "Not found" covers a wrong number or the wrong bank.
export async function resolveAccount(bankCode: string, accountNumber: string): Promise<BankCheck> {
    if (fake) {
        if (accountNumber === "0000000000") return { ok: false, error: "ACCOUNT_NOT_FOUND" };
        return { ok: true, accountName: `TEST ACCOUNT ${accountNumber.slice(-4)}` };
    }
    if (!env.flwSecretKey) {
        console.error("[flutterwave] FLW_SECRET_KEY is not set — can't check bank accounts");
        return { ok: false, error: "BANK_CHECK_UNAVAILABLE" };
    }

    try {
        const { status, body } = await call("/accounts/resolve", {
            method: "POST",
            body: JSON.stringify({ account_number: accountNumber, account_bank: bankCode }),
        });
        const name = body?.data?.account_name;
        if (status === 200 && body?.status === "success" && typeof name === "string" && name.trim()) {
            return { ok: true, accountName: name.trim() };
        }
        // 400/404: no such account at that bank. Anything else is on Flutterwave's
        // side or ours (bad key, rate limit, outage).
        if (status === 400 || status === 404) return { ok: false, error: "ACCOUNT_NOT_FOUND" };
        console.error(`[flutterwave] account check failed: HTTP ${status} ${body?.message ?? ""}`);
        return { ok: false, error: "BANK_CHECK_UNAVAILABLE" };
    } catch (err: any) {
        console.error(`[flutterwave] account check failed: ${err?.message ?? err}`);
        return { ok: false, error: "BANK_CHECK_UNAVAILABLE" };
    }
}
