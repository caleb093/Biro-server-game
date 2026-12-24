import "dotenv/config";

const isProduction = process.env.NODE_ENV === "production";

function required(name: string, devFallback: string): string {
    const value = process.env[name];
    if (value) return value;
    if (isProduction) throw new Error(`❌ ${name} is not defined in environment variables.`);
    console.warn(`⚠️  ${name} not set — using a development default. Never do this in production.`);
    return devFallback;
}

// A page served from a private network address (http://192.168.x.x:3000, 10.x.x.x,
// 172.16–31.x.x): the dev client opened on a phone through this PC's local IP.
const LAN_ORIGIN = /^http:\/\/(10\.\d{1,3}|192\.168|172\.(1[6-9]|2\d|3[01]))\.\d{1,3}\.\d{1,3}(:\d+)?$/;

export const env = {
    isProduction,
    port: Number(process.env.PORT) || 4000,
    mongoUri: required("MONGO_URI", "mongodb://127.0.0.1:27017/birogame"),
    jwtSecret: required("JWT_SECRET", "dev-only-insecure-secret"),
    jwtExpiresIn: process.env.JWT_EXPIRES_IN || "7d",
    // Admin sessions are short: the admin site asks for the email + password again after this.
    adminJwtExpiresIn: process.env.ADMIN_JWT_EXPIRES_IN || "12h",
    // How many proxies sit in front of the server. Express needs it to read the
    // player's real IP for rate limiting; 0 = none (local development).
    // Render is 3 (Cloudflare → Render edge → Render load balancer), verified via
    // /api/ip. Render sets RENDER=true on every service, so it doesn't hinge on
    // NODE_ENV. Too high lets clients spoof their IP; too low lumps players together.
    trustProxy: Number(process.env.TRUST_PROXY ?? (process.env.RENDER ? 3 : isProduction ? 1 : 0)) || 0,
    // Comma-separated list of allowed frontend origins (REST + socket.io CORS). In
    // development, also the client opened from a phone on the same Wi-Fi.
    clientOrigins: [
        ...(process.env.CLIENT_ORIGIN || "http://localhost:3000").split(",").map((o) => o.trim()),
        ...(isProduction ? [] : [LAN_ORIGIN]),
    ] as (string | RegExp)[],
    // Comma-separated origins of the admin site (REST only; it doesn't use sockets).
    adminOrigins: (process.env.ADMIN_ORIGIN || (isProduction ? "" : "http://localhost:3001"))
        .split(",")
        .map((o) => o.trim())
        .filter(Boolean),
    // Flutterwave secret key (v3), for checking Beat the Dev bank accounts
    // (services/flutterwave.ts). Without it, development uses made-up test banks and
    // names; production refuses to check accounts.
    flwSecretKey: process.env.FLW_SECRET_KEY || "",
};
