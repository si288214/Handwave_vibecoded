import http from "node:http";
import { execFile, spawn } from "node:child_process";
import { readFile, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import worker from "../dist/server/index.js";

const HOST = "127.0.0.1";
const BRIDGE_PORT = 4312;
const ARTWORK_PATH = path.join(tmpdir(), `handwave-artwork-${process.pid}`);
const WEB_PORTS = Array.from({ length: 10 }, (_, index) => 3000 + index);
const APP_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const ASSET_ROOT = path.join(APP_ROOT, "dist", "client");
const allowedOrigins = new Set(WEB_PORTS.flatMap((port) => [
  `http://localhost:${port}`,
  `http://127.0.0.1:${port}`,
]));

const mimeTypes = new Map([
  [".css", "text/css; charset=utf-8"],
  [".html", "text/html; charset=utf-8"],
  [".js", "text/javascript; charset=utf-8"],
  [".json", "application/json; charset=utf-8"],
  [".svg", "image/svg+xml"],
  [".wasm", "application/wasm"],
]);

function runAppleScript(lines) {
  return new Promise((resolve, reject) => {
    const args = lines.flatMap((line) => ["-e", line]);
    execFile("/usr/bin/osascript", args, { timeout: 3000 }, (error, stdout) => {
      if (error) reject(error);
      else resolve(stdout.trim());
    });
  });
}

function mediaScript(command) {
  return [
    'if application "Spotify" is running then',
    `tell application "Spotify" to ${command}`,
    'else if application "Music" is running then',
    `tell application "Music" to ${command}`,
    "end if",
  ];
}

function nowPlayingScript() {
  return [
    'if application "Spotify" is running then',
    'tell application "Spotify"',
    'if player state is stopped then return "Spotify||||||stopped"',
    "set currentItem to current track",
    'set artURL to ""',
    'try',
    'set artURL to artwork url of currentItem',
    'end try',
    'return "Spotify||" & (name of currentItem) & "||" & (artist of currentItem) & "||" & (album of currentItem) & "||" & (player state as text) & "||" & artURL',
    "end tell",
    'else if application "Music" is running then',
    'tell application "Music"',
    'if player state is stopped then return "Music||||||stopped"',
    "set currentItem to current track",
    'return "Music||" & (name of currentItem) & "||" & (artist of currentItem) & "||" & (album of currentItem) & "||" & (player state as text)',
    "end tell",
    "end if",
    'return "Mac||||||stopped"',
  ];
}

async function readMusicArtwork() {
  const result = await runAppleScript([
    `set artworkPath to POSIX file "${ARTWORK_PATH}"`,
    "set fileReference to missing value",
    "try",
    'if application "Music" is not running then return ""',
    'tell application "Music"',
    "set artworkData to raw data of artwork 1 of current track",
    "end tell",
    "set fileReference to open for access artworkPath with write permission",
    "set eof fileReference to 0",
    "write artworkData to fileReference",
    "close access fileReference",
    'return "ok"',
    "on error",
    "try",
    "if fileReference is not missing value then close access fileReference",
    "end try",
    'return ""',
    "end try",
  ]);
  return result === "ok" ? readFile(ARTWORK_PATH) : null;
}

function artworkType(data) {
  if (data[0] === 0x89 && data[1] === 0x50 && data[2] === 0x4e && data[3] === 0x47) return "image/png";
  if (data[0] === 0x47 && data[1] === 0x49 && data[2] === 0x46) return "image/gif";
  if ((data[0] === 0x49 && data[1] === 0x49) || (data[0] === 0x4d && data[1] === 0x4d)) return "image/tiff";
  return "image/jpeg";
}

function json(response, status, payload) {
  response.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(payload));
}

function createBridge() {
  return http.createServer(async (request, response) => {
    const origin = request.headers.origin;
    if (origin && allowedOrigins.has(origin)) {
      response.setHeader("Access-Control-Allow-Origin", origin);
      response.setHeader("Vary", "Origin");
    }
    response.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
    response.setHeader("Access-Control-Allow-Headers", "Content-Type");

    if (request.method === "OPTIONS") {
      response.writeHead(origin && allowedOrigins.has(origin) ? 204 : 403).end();
      return;
    }
    if (origin && !allowedOrigins.has(origin)) {
      json(response, 403, { error: "Origin not allowed" });
      return;
    }
    if (request.method === "GET" && request.url === "/health") {
      json(response, 200, { ok: true });
      return;
    }
    if (request.method === "GET" && request.url === "/now-playing") {
      try {
        const [rawTrack, rawVolume] = await Promise.all([
          runAppleScript(nowPlayingScript()),
          runAppleScript(["output volume of (get volume settings)"]),
        ]);
        const [source = "Mac", title = "", artist = "", album = "", state = "stopped", artworkURL = ""] = rawTrack.split("||");
        const artworkKey = encodeURIComponent(`${title}-${artist}-${album}`);
        json(response, 200, {
          source,
          title,
          artist,
          album,
          state,
          artwork: artworkURL || (source === "Music" && title ? `http://${HOST}:${BRIDGE_PORT}/artwork?track=${artworkKey}` : ""),
          volume: Number(rawVolume),
        });
      } catch (error) {
        json(response, 500, { error: error.message });
      }
      return;
    }
    if (request.method === "GET" && request.url?.startsWith("/artwork")) {
      try {
        const artwork = await readMusicArtwork();
        if (!artwork) {
          response.writeHead(404).end();
          return;
        }
        response.writeHead(200, { "Cache-Control": "no-cache", "Content-Type": artworkType(artwork) }).end(artwork);
      } catch {
        response.writeHead(404).end();
      }
      return;
    }
    if (request.method !== "POST") {
      response.writeHead(404).end();
      return;
    }

    let body = "";
    request.on("data", (chunk) => {
      body += chunk;
      if (body.length > 1024) request.destroy();
    });
    request.on("end", async () => {
      try {
        if (request.url === "/volume") {
          const value = Number(JSON.parse(body).volume);
          if (!Number.isInteger(value) || value < 0 || value > 100) throw new Error("Invalid volume");
          await runAppleScript([`set volume output volume ${value}`]);
        } else if (request.url === "/media/toggle") {
          await runAppleScript(mediaScript("playpause"));
        } else if (request.url === "/media/next") {
          await runAppleScript(mediaScript("next track"));
        } else if (request.url === "/media/previous") {
          await runAppleScript(mediaScript("previous track"));
        } else {
          response.writeHead(404).end();
          return;
        }
        json(response, 200, { ok: true });
      } catch (error) {
        json(response, 500, { error: error.message });
      }
    });
  });
}

async function assetResponse(request) {
  const pathname = decodeURIComponent(new URL(request.url).pathname);
  const relative = pathname.replace(/^\/+/, "");
  if (!relative) return new Response("Not found", { status: 404 });
  const filename = path.resolve(ASSET_ROOT, relative);
  if (!filename.startsWith(`${ASSET_ROOT}${path.sep}`)) return new Response("Forbidden", { status: 403 });
  try {
    const info = await stat(filename);
    if (!info.isFile()) return new Response("Not found", { status: 404 });
    const body = await readFile(filename);
    return new Response(body, {
      headers: {
        "Cache-Control": relative.startsWith("assets/") ? "public, max-age=31536000, immutable" : "no-cache",
        "Content-Type": mimeTypes.get(path.extname(filename)) ?? "application/octet-stream",
      },
    });
  } catch (error) {
    if (error.code === "ENOENT") return new Response("Not found", { status: 404 });
    throw error;
  }
}

async function toRequest(request, port) {
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  const method = request.method ?? "GET";
  return new Request(`http://localhost:${port}${request.url}`, {
    method,
    headers: request.headers,
    body: method === "GET" || method === "HEAD" ? undefined : Buffer.concat(chunks),
  });
}

async function sendNodeResponse(nodeResponse, webResponse, headOnly = false) {
  nodeResponse.statusCode = webResponse.status;
  webResponse.headers.forEach((value, key) => nodeResponse.setHeader(key, value));
  if (headOnly || !webResponse.body) {
    nodeResponse.end();
    return;
  }
  nodeResponse.end(Buffer.from(await webResponse.arrayBuffer()));
}

function createWebServer(portRef) {
  return http.createServer(async (request, response) => {
    try {
      const webRequest = await toRequest(request, portRef.value);
      let webResponse = await assetResponse(webRequest);
      if (webResponse.status === 404) {
        webResponse = await worker.fetch(webRequest, { ASSETS: { fetch: assetResponse } }, {
          waitUntil() {},
          passThroughOnException() {},
        });
      }
      await sendNodeResponse(response, webResponse, request.method === "HEAD");
    } catch (error) {
      json(response, 500, { error: error.message });
    }
  });
}

async function listen(server, ports) {
  for (const port of ports) {
    try {
      await new Promise((resolve, reject) => {
        const onError = (error) => {
          server.off("listening", onListening);
          reject(error);
        };
        const onListening = () => {
          server.off("error", onError);
          resolve();
        };
        server.once("error", onError);
        server.once("listening", onListening);
        server.listen(port, HOST);
      });
      return port;
    } catch (error) {
      if (error.code !== "EADDRINUSE") throw error;
    }
  }
  throw new Error(`Handwave could not start: ports ${ports.join(" and ")} are already in use.`);
}

async function bridgeAlreadyRunning() {
  try {
    const response = await fetch(`http://${HOST}:${BRIDGE_PORT}/health`);
    return response.ok;
  } catch {
    return false;
  }
}

const bridge = createBridge();
let ownsBridge = false;
if (!(await bridgeAlreadyRunning())) {
  await listen(bridge, [BRIDGE_PORT]);
  ownsBridge = true;
}

const portRef = { value: 0 };
const web = createWebServer(portRef);
portRef.value = await listen(web, WEB_PORTS);
const url = `http://localhost:${portRef.value}`;
console.log(`Handwave ready at ${url}`);
if (process.env.HANDWAVE_NO_OPEN !== "1") {
  spawn("/usr/bin/open", [url], { detached: true, stdio: "ignore" }).unref();
}

function shutdown() {
  web.close();
  if (ownsBridge) bridge.close();
  setTimeout(() => process.exit(0), 250).unref();
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
