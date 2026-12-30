import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { randomUUID } from "node:crypto";
import { WebSocketServer, type WebSocket } from "ws";
import type { Hub } from "./hub.js";

export function startServer(hub: Hub, host: string, port: number) {
  const server = createServer((req, res) => handleHttp(hub, req, res));
  const wss = new WebSocketServer({ server, path: "/ws" });

  wss.on("connection", (ws) => attachClient(hub, ws));

  server.listen(port, host, () => {
    console.log(`liveconsole-hub listening on http://${host}:${port} (ws path /ws, auth=${hub.config.auth})`);
  });

  return { server, wss };
}

function handleHttp(hub: Hub, req: IncomingMessage, res: ServerResponse): void {
  const url = req.url ?? "/";
  if (req.method === "GET" && (url === "/health" || url.startsWith("/health?"))) {
    json(res, 200, hub.health());
    return;
  }
  if (req.method === "GET" && (url === "/catalog" || url.startsWith("/catalog?"))) {
    json(res, 200, { version: hub.health().catalogVersion, ...hub.getCatalog() });
    return;
  }
  if (req.method === "GET" && url === "/") {
    res.writeHead(200, { "content-type": "text/plain; charset=utf-8" });
    res.end("trunk-liveconsole-hub\nGET /health  GET /catalog  WS /ws\n");
    return;
  }
  res.writeHead(404, { "content-type": "text/plain" });
  res.end("not found\n");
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
  const data = JSON.stringify(body, null, 2);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
  });
  res.end(data);
}
