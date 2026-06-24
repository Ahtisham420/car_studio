/**
 * bahtsoldService.js
 * 
 * Handles interaction with the backend BahtSold auto-poster endpoints.
 */

const DEFAULT_API = "https://autovision-api-42fxwf4hka-uc.a.run.app";

function normalizeApiEnv(raw) {
  return String(raw ?? "")
    .trim()
    .replace(/^["']|["']$/g, "")
    .replace(/\/$/, "");
}

function apiBase() {
  const fromEnv = normalizeApiEnv(import.meta.env.VITE_API_BASE_URL);
  if (fromEnv === "local") return "";
  if (fromEnv) return fromEnv;
  if (import.meta.env.DEV) return "";
  return DEFAULT_API;
}

export async function postToBahtSold(listingData) {
  const base = apiBase();
  const res = await fetch(`${base}/api/post-to-bahtsold`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ listing: listingData }),
  });

  let payload;
  try {
    payload = await res.json();
  } catch {
    throw new Error("PARSE_ERROR");
  }

  if (payload && typeof payload === "object" && payload.error) {
    const code = payload.error;
    const err = new Error(code);
    if (payload.error_message) err.detail = payload.error_message;
    throw err;
  }

  if (!res.ok) {
    const msg = payload?.detail || payload?.error_message || res.statusText;
    throw new Error(typeof msg === "string" ? msg : "PARSE_ERROR");
  }

  return payload;
}

export async function openBahtSoldDashboard() {
  const base = apiBase();
  await fetch(`${base}/api/open-bahtsold-dashboard`);
}
