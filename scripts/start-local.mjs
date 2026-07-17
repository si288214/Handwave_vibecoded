import http from "node:http";
import { execFile } from "node:child_process";
import { spawn } from "node:child_process";

const HOST = "127.0.0.1";
const PORT = 4312;
const allowedOrigins = new Set([
  "http://localhost:3000",
  "http://localhost:3001",
  "http://127.0.0.1:3000",
  "http://127.0.0.1:3001",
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
    'set currentItem to current track',
    'return "Spotify||" & (name of currentItem) & "||" & (artist of currentItem) & "||" & (album of currentItem) & "||" & (player state as text)',
    'end tell',
    'else if application "Music" is running then',
    'tell application "Music"',
    'if player state is stopped then return "Music||||||stopped"',
    'set currentItem to current track',
    'return "Music||" & (name of currentItem) & "||" & (artist of currentItem) & "||" & (album of currentItem) & "||" & (player state as text)',
    'end tell',
    'end if',
    'return "Mac||||||stopped"',
  ];
}

const bridge = http.createServer(async (request, response) => {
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
    response.writeHead(403, { "Content-Type": "application/json" }).end('{"error":"Origin not allowed"}');
    return;
  }
  if (request.method === "GET" && request.url === "/health") {
    response.writeHead(200, { "Content-Type": "application/json" }).end('{"ok":true}');
    return;
  }
  if (request.method === "GET" && request.url === "/now-playing") {
    try {
      const [rawTrack, rawVolume] = await Promise.all([
        runAppleScript(nowPlayingScript()),
        runAppleScript(["output volume of (get volume settings)"]),
      ]);
      const [source = "Mac", title = "", artist = "", album = "", state = "stopped"] = rawTrack.split("||");
      response.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({
        source,
        title,
        artist,
        album,
        state,
        volume: Number(rawVolume),
      }));
    } catch (error) {
      response.writeHead(500, { "Content-Type": "application/json" }).end(JSON.stringify({ error: error.message }));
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
      response.writeHead(200, { "Content-Type": "application/json" }).end('{"ok":true}');
    } catch (error) {
      response.writeHead(500, { "Content-Type": "application/json" }).end(JSON.stringify({ error: error.message }));
    }
  });
});

bridge.on("error", (error) => {
  if (error.code === "EADDRINUSE") {
    console.error(`Mac volume bridge is already running on ${HOST}:${PORT}.`);
  } else {
    console.error("Mac volume bridge failed:", error.message);
  }
  process.exit(1);
});

bridge.listen(PORT, HOST, () => {
  console.log(`Mac volume bridge ready at http://${HOST}:${PORT}`);
});

const dev = spawn("npm", ["run", "dev"], { stdio: "inherit", env: process.env });

function shutdown(signal) {
  dev.kill(signal);
  bridge.close(() => process.exit(0));
}

process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));
dev.on("exit", (code) => {
  bridge.close(() => process.exit(code ?? 0));
});
