/**
 * Turn what a person pastes for a recorder into a WebSocket API URL.
 * Accepts `http(s)://host:port`, `ws(s)://…`, with or without `/api/ws`.
 */
export function recorderWsUrl(input: string): string {
  const raw = input.trim();
  if (!raw) throw new Error("enter the recorder's address");

  let u: URL;
  try {
    const withScheme = /^[a-z]+:\/\//i.test(raw) ? raw : `http://${raw}`;
    u = new URL(withScheme);
  } catch {
    throw new Error("that doesn't look like a URL (try http://192.168.1.10:8080)");
  }

  if (u.protocol === "http:") u.protocol = "ws:";
  else if (u.protocol === "https:") u.protocol = "wss:";
  else if (u.protocol !== "ws:" && u.protocol !== "wss:") {
    throw new Error("use http(s) or ws(s)");
  }

  u.hash = "";
  u.pathname = "/api/ws";
  u.search = u.search; // keep ?token= if someone pasted it (unusual)
  return u.toString().replace(/\/$/, "");
}

/** HTTP origin of a recorder from its WebSocket API URL (`wss://host/api/ws` → `https://host`). */
export function recorderHttpBase(wsUrl: string): string {
  const u = new URL(wsUrl);
  if (u.protocol === "ws:") u.protocol = "http:";
  else if (u.protocol === "wss:") u.protocol = "https:";
  u.pathname = "";
  u.search = "";
  u.hash = "";
  return u.toString().replace(/\/$/, "");
}

/** Short id from a label: "Home radio" → "home-radio". */
export function slugId(label: string, fallback = "recorder"): string {
  const s = label
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
  return s || fallback;
}
