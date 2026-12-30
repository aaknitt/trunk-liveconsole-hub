import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { randomUUID } from "node:crypto";
import { readFileSync, existsSync } from "node:fs";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { WebSocketServer, type WebSocket } from "ws";
import type { Hub } from "./hub.js";
import type { RecorderConfig } from "./config.js";
import { recorderWsUrl, slugId } from "./urls.js";

const PUBLIC = join(fileURLToPath(new URL(".", import.meta.url)), "..", "public");

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
};

export function startServer(hub: Hub, host: string, port: number) {
  const server = createServer((req, res) => {
    void handleHttp(hub, req, res);
  });
  const wss = new WebSocketServer({ server, path: "/ws" });
  wss.on("connection", (ws) => attachClient(hub, ws));

  server.listen(port, host, () => {
    console.log(`liveconsole-hub  http://${host === "0.0.0.0" ? "127.0.0.1" : host}:${port}/`);
    console.log(`  listen:  /`);
    console.log(`  admin:   /admin`);
    console.log(`  health:  /health`);
  });

  return { server, wss };
}

async function handleHttp(hub: Hub, req: IncomingMessage, res: ServerResponse): Promise<void> {
  const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`);
  const path = url.pathname;

  try {
    if (req.method === "GET" && path === "/health") {
      json(res, 200, hub.health());
      return;
    }
    if (req.method === "GET" && path === "/catalog") {
      json(res, 200, { version: hub.health().catalogVersion, ...hub.getCatalog() });
      return;
    }
    if (path === "/api/recorders" || path.startsWith("/api/recorders/")) {
      await handleRecordersApi(hub, req, res, path);
      return;
    }
    if (req.method === "GET") {
      serveStatic(res, path);
      return;
    }
    res.writeHead(405).end("method not allowed\n");
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    json(res, 400, { error: msg });
  }
}

async function handleRecordersApi(hub: Hub, req: IncomingMessage, res: ServerResponse, path: string): Promise<void> {
  if (req.method === "GET" && path === "/api/recorders") {
    json(res, 200, { recorders: hub.listRecorders() });
    return;
  }

  if (req.method === "POST" && path === "/api/recorders") {
    const body = await readJson(req);
    const rec = recorderFromBody(body, hub, true);
    hub.upsertRecorder(rec);
    json(res, 201, { recorder: hub.listRecorders().find((r) => r.id === rec.id) });
    return;
  }

  const m = /^\/api\/recorders\/([^/]+)$/.exec(path);
  if (!m) {
    res.writeHead(404).end("not found\n");
    return;
  }
  const id = decodeURIComponent(m[1]);

  if (req.method === "PUT") {
    const body = await readJson(req);
    const rec = recorderFromBody({ ...body, id }, hub, false);
    if (!hub.config.recorders.some((r) => r.id === id) && body.id && body.id !== id) {
      throw new Error("id mismatch");
    }
    // Allow rename only by deleting+adding; keep id fixed on PUT.
    hub.upsertRecorder({ ...rec, id });
    json(res, 200, { recorder: hub.listRecorders().find((r) => r.id === id) });
    return;
  }

  if (req.method === "DELETE") {
    if (!hub.removeRecorder(id)) {
      json(res, 404, { error: "recorder not found" });
      return;
    }
    json(res, 200, { ok: true });
    return;
  }

  res.writeHead(405).end("method not allowed\n");
}

function recorderFromBody(body: Record<string, unknown>, hub: Hub, isNew: boolean): RecorderConfig {
  const label = String(body.label ?? body.name ?? "").trim();
  let id = String(body.id ?? "").trim();
  if (!id) id = slugId(label || "recorder");
  if (isNew) {
    let base = id;
    let n = 2;
    while (hub.config.recorders.some((r) => r.id === id)) {
      id = `${base}-${n++}`;
    }
  }
  const address = String(body.address ?? body.url ?? "").trim();
  if (!address) throw new Error("enter the recorder's address (e.g. http://192.168.1.10:8080)");
  const url = recorderWsUrl(address);
  const tokenRaw = body.token;
  const keepToken = body.keepToken === true;
  const existing = hub.config.recorders.find((r) => r.id === id);
  let token: string | undefined;
  if (typeof tokenRaw === "string" && tokenRaw.trim()) token = tokenRaw.trim();
  else if (keepToken && existing?.token) token = existing.token;
  else if (!isNew && tokenRaw === undefined && existing?.token) token = existing.token;

  return {
    id,
    url,
    ...(label ? { label } : {}),
    ...(token ? { token } : {}),
  };
}

function serveStatic(res: ServerResponse, path: string): void {
  let rel = path === "/" ? "/index.html" : path === "/admin" ? "/admin.html" : path;
  rel = normalize(rel).replace(/^(\.\.(\/|\\|$))+/, "");
  const file = join(PUBLIC, rel);
  if (!file.startsWith(PUBLIC) || !existsSync(file)) {
    res.writeHead(404, { "content-type": "text/plain" }).end("not found\n");
    return;
  }
  const data = readFileSync(file);
  res.writeHead(200, { "content-type": MIME[extname(file)] ?? "application/octet-stream" }).end(data);
}

function attachClient(hub: Hub, ws: WebSocket): void {
  const id = randomUUID();
  const session = {
    id,
    filters: [] as import("./listenHub.js").HubFilter[],
    sendJson(msg: unknown) {
      if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(msg));
    },
    sendBinary(buf: Buffer) {
      if (ws.readyState === ws.OPEN) ws.send(buf);
    },
  };
  hub.addClient(session);

  ws.on("message", (data, isBinary) => {
    if (isBinary) return;
    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(data.toString()) as Record<string, unknown>;
    } catch {
      return;
    }
    hub.handleClientMessage(id, msg);
  });

  ws.on("close", () => hub.removeClient(id));
  ws.on("error", () => hub.removeClient(id));
}

function json(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
  });
  res.end(JSON.stringify(body, null, 2));
}

function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      try {
        const raw = Buffer.concat(chunks).toString("utf8") || "{}";
        const v = JSON.parse(raw) as unknown;
        if (!v || typeof v !== "object") reject(new Error("JSON object required"));
        else resolve(v as Record<string, unknown>);
      } catch (e) {
        reject(e instanceof Error ? e : new Error("invalid JSON"));
      }
    });
    req.on("error", reject);
  });
}
