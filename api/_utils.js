// ─── Shared API utilities ─────────────────────────────────────────────────────
import { readFileSync, existsSync } from "node:fs";
import { google }                   from "googleapis";

export const SCOPES = ["https://www.googleapis.com/auth/spreadsheets"];

/**
 * Load Google service-account credentials from whichever source is available:
 *   1. GOOGLE_SERVICE_ACCOUNT_JSON_B64 env var (base-64 encoded JSON)
 *   2. GOOGLE_SERVICE_ACCOUNT_JSON env var (raw JSON string)
 *   3. GOOGLE_SERVICE_ACCOUNT_FILE env var (path to JSON file)
 *   4. Well-known filenames in the project root
 */
export function getServiceAccountCredentials() {
  if (process.env.GOOGLE_SERVICE_ACCOUNT_JSON_B64) {
    return JSON.parse(
      Buffer.from(process.env.GOOGLE_SERVICE_ACCOUNT_JSON_B64, "base64").toString("utf8")
    );
  }
  if (process.env.GOOGLE_SERVICE_ACCOUNT_JSON) {
    return JSON.parse(process.env.GOOGLE_SERVICE_ACCOUNT_JSON);
  }
  if (process.env.GOOGLE_SERVICE_ACCOUNT_FILE) {
    return JSON.parse(readFileSync(process.env.GOOGLE_SERVICE_ACCOUNT_FILE, "utf8"));
  }
  const candidates = [
    "root-bricolage-494814-e1-2327d7da3d0c.json",
    "service-account.json",
    "credentials.json",
    "google-service-account.json",
  ];
  for (const f of candidates) {
    if (existsSync(f)) return JSON.parse(readFileSync(f, "utf8"));
  }
  throw new Error(
    "Missing Google service account credentials. Set GOOGLE_SERVICE_ACCOUNT_JSON_B64, " +
    "GOOGLE_SERVICE_ACCOUNT_JSON, or GOOGLE_SERVICE_ACCOUNT_FILE, or place a known " +
    "credentials file in the project root."
  );
}

/** Return an authenticated GoogleAuth instance. */
export async function getAuth() {
  return new google.auth.GoogleAuth({
    credentials: getServiceAccountCredentials(),
    scopes: SCOPES,
  });
}

/**
 * Convert a 1-based column number to A1 letter notation.
 *   1 → "A",  26 → "Z",  27 → "AA", …
 */
export function toA1Col(n) {
  let col = "";
  while (n > 0) {
    const rem = (n - 1) % 26;
    col = String.fromCharCode(65 + rem) + col;
    n   = Math.floor((n - 1) / 26);
  }
  return col;
}
