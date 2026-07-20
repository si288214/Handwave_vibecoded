"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { FilesetResolver, HandLandmarker } from "@mediapipe/tasks-vision";

type Landmark = { x: number; y: number; z: number };
type Gesture = "No hand" | "Open palm" | "Fist" | "Pinch" | "Tracking";
type ControlMode = "Idle" | "Track ready" | "Changing track" | "Volume ready" | "Volume grabbed" | "Button ready" | "Button pressed";
type VirtualAction = "previous" | "play" | "next";
type NowPlaying = { source: string; title: string; artist: string; album: string; artwork: string; playing: boolean };

const emptyTrack: NowPlaying = { source: "Mac", title: "Nothing playing", artist: "Open Spotify or Music", album: "", artwork: "", playing: false };

function HandIcon({ open = true }: { open?: boolean }) {
  return <span aria-hidden="true" className="gesture-emoji">{open ? "✋" : "✊"}</span>;
}

export default function Home() {
  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const volumeRailRef = useRef<HTMLDivElement>(null);
  const volumeHandleRef = useRef<HTMLElement>(null);
  const rafRef = useRef<number | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const motionRef = useRef<{ x: number; y: number; time: number }[]>([]);
  const volumeContactFramesRef = useRef(0);
  const volumeGrabbedRef = useRef(false);
  const volumeRef = useRef(50);
  const macVolumeRef = useRef({ sentAt: 0, value: -1 });
  const cooldownRef = useRef({ swipe: 0 });
  const pinchConsumedRef = useRef(false);

  const [enabled, setEnabled] = useState(false);
  const [loading, setLoading] = useState(false);
  const [startupStep, setStartupStep] = useState("Loading hand tracker");
  const [error, setError] = useState("");
  const [gesture, setGesture] = useState<Gesture>("No hand");
  const [controlMode, setControlMode] = useState<ControlMode>("Idle");
  const [volume, setVolume] = useState(50);
  const [macBridge, setMacBridge] = useState<"connected" | "offline">("offline");
  const [nowPlaying, setNowPlaying] = useState<NowPlaying>(emptyTrack);
  const [handPosition, setHandPosition] = useState({ x: 50, y: 50 });
  const [hoveredAction, setHoveredAction] = useState<VirtualAction | null>(null);
  const [pressedAction, setPressedAction] = useState<VirtualAction | null>(null);

  const refreshNowPlaying = useCallback(async () => {
    try {
      const response = await fetch("http://127.0.0.1:4312/now-playing");
      if (!response.ok) throw new Error("Bridge unavailable");
      const data = await response.json();
      const nextVolume = Math.max(0, Math.min(100, Number(data.volume) || 0));
      volumeRef.current = nextVolume;
      setVolume(nextVolume);
      setNowPlaying({
        source: data.source || "Mac",
        title: data.title || "Nothing playing",
        artist: data.artist || "Open Spotify or Music",
        album: data.album || "",
        artwork: data.artwork || "",
        playing: data.state === "playing",
      });
      setMacBridge("connected");
    } catch {
      setMacBridge("offline");
    }
  }, []);

  const sendMacCommand = useCallback(async (path: string, payload?: object) => {
    try {
      const response = await fetch(`http://127.0.0.1:4312${path}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload ?? {}),
      });
      if (!response.ok) throw new Error("Mac bridge rejected command");
      setMacBridge("connected");
      if (path.startsWith("/media/")) window.setTimeout(refreshNowPlaying, 450);
    } catch {
      setMacBridge("offline");
    }
  }, [refreshNowPlaying]);

  const setVolumeLevel = useCallback((next: number) => {
    const value = Math.max(0, Math.min(100, Math.round(next)));
    if (Math.abs(value - volumeRef.current) < 1) return;
    volumeRef.current = value;
    setVolume(value);
    const now = performance.now();
    if (now - macVolumeRef.current.sentAt > 90 && value !== macVolumeRef.current.value) {
      macVolumeRef.current = { sentAt: now, value };
      void sendMacCommand("/volume", { volume: value });
    }
  }, [sendMacCommand]);

  const changeTrack = useCallback((direction: number) => {
    setControlMode("Changing track");
    void sendMacCommand(direction > 0 ? "/media/next" : "/media/previous");
    window.setTimeout(() => setControlMode("Track ready"), 900);
  }, [sendMacCommand]);

  const togglePlayback = useCallback(() => {
    setNowPlaying((current) => ({ ...current, playing: !current.playing }));
    void sendMacCommand("/media/toggle");
  }, [sendMacCommand]);

  const drawHand = useCallback((landmarks: Landmark[]) => {
    const canvas = canvasRef.current;
    const video = videoRef.current;
    if (!canvas || !video) return;
    const width = video.clientWidth;
    const height = video.clientHeight;
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
    }
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.clearRect(0, 0, width, height);
    const connections = [[0,1],[1,2],[2,3],[3,4],[0,5],[5,6],[6,7],[7,8],[5,9],[9,10],[10,11],[11,12],[9,13],[13,14],[14,15],[15,16],[13,17],[17,18],[18,19],[19,20],[0,17]];
    ctx.strokeStyle = "rgba(232,255,86,.82)";
    ctx.lineWidth = 3;
    connections.forEach(([a,b]) => {
      ctx.beginPath();
      ctx.moveTo((1 - landmarks[a].x) * width, landmarks[a].y * height);
      ctx.lineTo((1 - landmarks[b].x) * width, landmarks[b].y * height);
      ctx.stroke();
    });
    ctx.fillStyle = "#fff";
    landmarks.forEach((point, index) => {
      ctx.beginPath();
      ctx.arc((1 - point.x) * width, point.y * height, index === 4 || index === 8 ? 6 : 4, 0, Math.PI * 2);
      ctx.fill();
    });
  }, []);

  const processHand = useCallback((landmarks: Landmark[]) => {
    const now = performance.now();
    const x = 1 - landmarks[8].x;
    const y = landmarks[8].y;
    const palm = Math.hypot(landmarks[0].x - landmarks[9].x, landmarks[0].y - landmarks[9].y);
    const pinching = Math.hypot(landmarks[4].x - landmarks[8].x, landmarks[4].y - landmarks[8].y) < palm * 0.48;
    const tips = [8, 12, 16, 20];
    const extended = tips.filter((tip) => Math.hypot(landmarks[tip].x - landmarks[0].x, landmarks[tip].y - landmarks[0].y) > palm * 1.55).length;
    const pose: Gesture = pinching ? "Pinch" : extended >= 3 ? "Open palm" : extended === 0 ? "Fist" : "Tracking";

    if (!pinching) {
      pinchConsumedRef.current = false;
      setPressedAction(null);
    }

    setHandPosition({ x: x * 100, y: y * 100 });
    setGesture(pose);
    drawHand(landmarks);

    let virtualAction: VirtualAction | null = null;
    const video = videoRef.current;
    const videoBounds = video?.getBoundingClientRect();
    if (videoBounds) {
      const element = document.elementFromPoint(videoBounds.left + x * videoBounds.width, videoBounds.top + y * videoBounds.height);
      const virtualButton = element?.closest<HTMLButtonElement>("[data-virtual-action]");
      const candidate = virtualButton?.dataset.virtualAction;
      if (candidate === "previous" || candidate === "play" || candidate === "next") virtualAction = candidate;
    }

    if (virtualAction) {
      setHoveredAction(virtualAction);
      setControlMode(pinching ? "Button pressed" : "Button ready");
      motionRef.current = [];
      volumeGrabbedRef.current = false;
      volumeContactFramesRef.current = 0;
      if (pinching && !pinchConsumedRef.current) {
        pinchConsumedRef.current = true;
        setPressedAction(virtualAction);
        setControlMode("Button pressed");
        if (virtualAction === "previous") changeTrack(-1);
        else if (virtualAction === "next") changeTrack(1);
        else togglePlayback();
      }
      return;
    }

    setHoveredAction(null);

    const rail = volumeRailRef.current?.getBoundingClientRect();
    const handle = volumeHandleRef.current?.getBoundingClientRect();
    const pointerX = videoBounds ? videoBounds.left + x * videoBounds.width : 0;
    const pointerY = videoBounds ? videoBounds.top + y * videoBounds.height : 0;
    const handleX = handle ? handle.left + handle.width / 2 : 0;
    const handleY = handle ? handle.top + handle.height / 2 : 0;
    const handleHitRadius = handle ? Math.max(22, handle.width * 0.85) : 0;
    const touchingVolumeHandle = Boolean(handle && Math.hypot(pointerX - handleX, pointerY - handleY) <= handleHitRadius);

    if (!volumeGrabbedRef.current) {
      volumeContactFramesRef.current = touchingVolumeHandle ? volumeContactFramesRef.current + 1 : 0;
      if (volumeContactFramesRef.current >= 2) volumeGrabbedRef.current = true;
    }

    if (volumeGrabbedRef.current) {
      const railCenterX = rail ? rail.left + rail.width / 2 : pointerX;
      const leftRail = !rail || Math.abs(pointerX - railCenterX) > 44;
      const leftVerticalRange = !rail || pointerY < rail.top - 28 || pointerY > rail.bottom + 28;
      if (leftRail || leftVerticalRange) {
        volumeGrabbedRef.current = false;
        volumeContactFramesRef.current = 0;
      } else {
        setControlMode("Volume grabbed");
        setVolumeLevel(((rail.bottom - pointerY) / rail.height) * 100);
        motionRef.current = [];
        return;
      }
    }

    if (touchingVolumeHandle) {
      setControlMode("Volume ready");
      motionRef.current = [];
      return;
    }

    volumeContactFramesRef.current = 0;
    if (x > 0.72) {
      setControlMode("Idle");
      motionRef.current = [];
      return;
    }

    setControlMode("Track ready");
    motionRef.current.push({ x, y, time: now });
    motionRef.current = motionRef.current.filter((point) => now - point.time < 480);
    const start = motionRef.current[0];
    if (start && now > cooldownRef.current.swipe) {
      const dx = x - start.x;
      const dy = Math.abs(y - start.y);
      if (Math.abs(dx) > 0.2 && dy < 0.16) {
        changeTrack(dx > 0 ? 1 : -1);
        cooldownRef.current.swipe = now + 1100;
        motionRef.current = [];
      }
    }
  }, [changeTrack, drawHand, setVolumeLevel, togglePlayback]);

  const enable = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      setStartupStep("Waiting for camera permission");
      if (!navigator.mediaDevices?.getUserMedia) throw new Error("Camera access is not available in this browser.");
      let stream: MediaStream;
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "user", width: 1280, height: 720 }, audio: false });
      } catch (cameraError) {
        const name = cameraError instanceof DOMException ? cameraError.name : "";
        if (name === "NotAllowedError" || name === "PermissionDeniedError") throw new Error("Camera permission is blocked. Allow camera access for localhost, then try again.");
        if (name === "NotFoundError") throw new Error("No camera was found.");
        if (name === "NotReadableError") throw new Error("Your camera is busy in another app.");
        throw cameraError;
      }
      streamRef.current = stream;
      if (!videoRef.current) return;
      videoRef.current.srcObject = stream;
      await videoRef.current.play();

      setStartupStep("Loading hand tracker");
      const fileset = await FilesetResolver.forVisionTasks("/mediapipe/wasm");
      const options = {
        baseOptions: { modelAssetPath: "/mediapipe/hand_landmarker.task", delegate: "GPU" as const },
        runningMode: "VIDEO" as const,
        numHands: 1,
        minHandDetectionConfidence: 0.58,
        minTrackingConfidence: 0.55,
      };
      let landmarker: HandLandmarker;
      try {
        landmarker = await HandLandmarker.createFromOptions(fileset, options);
      } catch {
        landmarker = await HandLandmarker.createFromOptions(fileset, { ...options, baseOptions: { ...options.baseOptions, delegate: "CPU" } });
      }
      setEnabled(true);
      const detect = () => {
        const video = videoRef.current;
        const canvas = canvasRef.current;
        if (!video) return;
        const result = landmarker.detectForVideo(video, performance.now());
        if (result.landmarks?.[0]) processHand(result.landmarks[0]);
        else {
          setGesture("No hand");
          setControlMode("Idle");
          volumeGrabbedRef.current = false;
          volumeContactFramesRef.current = 0;
          motionRef.current = [];
          const ctx = canvas?.getContext("2d");
          if (ctx && canvas) ctx.clearRect(0, 0, canvas.width, canvas.height);
        }
        rafRef.current = requestAnimationFrame(detect);
      };
      detect();
    } catch (cause) {
      streamRef.current?.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
      setError(cause instanceof Error ? cause.message : "Hand tracking could not start.");
    } finally {
      setLoading(false);
    }
  }, [processHand]);

  useEffect(() => {
    void refreshNowPlaying();
    const poll = window.setInterval(refreshNowPlaying, 2000);
    return () => {
      window.clearInterval(poll);
      if (rafRef.current) cancelAnimationFrame(rafRef.current);
      streamRef.current?.getTracks().forEach((track) => track.stop());
    };
  }, [refreshNowPlaying]);

  const trackActive = controlMode === "Track ready" || controlMode === "Changing track";
  const volumeActive = controlMode === "Volume ready" || controlMode === "Volume grabbed";

  return (
    <main className="app-shell">
      <nav className="topbar">
        <a className="brand" href="#top" aria-label="Handwave home"><span className="brand-mark">H</span> HANDWAVE</a>
        <div className={`status-pill ${macBridge === "connected" ? "active" : ""}`}><span />MAC {macBridge.toUpperCase()}</div>
      </nav>

      <section className="hero" id="top">
        <div className="intro">
          <p className="eyebrow">TWO ZONES · ZERO ACCIDENTS</p>
          <h1>GRAB THE<br />SOUND.</h1>
          <p className="lede">Your index fingertip is the cursor. Point at a playback button and pinch to press it, or touch the volume handle and glide vertically.</p>
          {!enabled && <button className="primary" onClick={enable} disabled={loading}>{loading ? "STARTING…" : "START CAMERA"}<span>↗</span></button>}
          {error && <p className="error" role="alert">{error}</p>}
        </div>

        <div className="camera-card">
          <video ref={videoRef} muted playsInline aria-label="Live camera feed" />
          <canvas ref={canvasRef} aria-hidden="true" />
          {!enabled && <div className="camera-empty"><div className="viewfinder" /><HandIcon /><strong>{loading ? startupStep.toUpperCase() : "CAMERA PREVIEW"}</strong><span>{loading ? "This can take a moment" : "Start to allow camera access"}</span></div>}
          {enabled && <>
            <div className={`track-zone ${trackActive ? "active" : ""}`}><span>TRACK ZONE</span><strong>{controlMode === "Changing track" ? "CHANGING…" : "SWIPE ↔"}</strong></div>
            <div className={`volume-zone ${volumeActive ? "active" : ""} ${controlMode === "Volume grabbed" ? "grabbed" : ""}`}>
              <span>VOLUME</span>
              <div ref={volumeRailRef} className="volume-rail"><i ref={volumeHandleRef} style={{ top: `${100 - volume}%` }} /></div>
              <strong>{controlMode === "Volume grabbed" ? "GLIDING" : controlMode === "Volume ready" ? "TOUCHING" : "TOUCH HANDLE"}</strong>
            </div>
          </>}
          <div className="corner-label">LIVE / 01</div>
          <div className="camera-transport" aria-label="Camera playback controls">
            <div className="media-box-title"><span>MEDIA CONTROLS</span><strong>POINT + PINCH TO PRESS</strong></div>
            <div className="camera-control-row">
              <button data-virtual-action="previous" className={`${hoveredAction === "previous" ? "virtual-hover" : ""} ${pressedAction === "previous" ? "virtual-pressed" : ""}`} onClick={() => changeTrack(-1)} aria-label="Previous track"><small>GO BACK</small><b>←</b></button>
              <button data-virtual-action="play" className={`camera-play ${hoveredAction === "play" ? "virtual-hover" : ""} ${pressedAction === "play" ? "virtual-pressed" : ""}`} onClick={togglePlayback} aria-label={nowPlaying.playing ? "Pause" : "Play"}><small>{nowPlaying.playing ? "PAUSE" : "PLAY"}</small><b>{nowPlaying.playing ? "Ⅱ" : "▶"}</b></button>
              <button data-virtual-action="next" className={`${hoveredAction === "next" ? "virtual-hover" : ""} ${pressedAction === "next" ? "virtual-pressed" : ""}`} onClick={() => changeTrack(1)} aria-label="Next track"><small>SKIP</small><b>→</b></button>
            </div>
          </div>
          {enabled && <div className="hand-dot" style={{ left: `${handPosition.x}%`, top: `${handPosition.y}%` }}><span>INDEX</span></div>}
          <div className="gesture-readout"><span>CONTROL STATUS</span><strong>{controlMode.toUpperCase()}</strong><small>{gesture.toUpperCase()}</small></div>
        </div>
      </section>

      <section className="control-deck" aria-label="Mac media controls">
        <div className={`album real-media ${nowPlaying.artwork ? "has-cover" : ""}`}>
          <span aria-hidden="true">♫</span>
          {nowPlaying.artwork && <img className="album-cover" src={nowPlaying.artwork} alt={`${nowPlaying.title} album cover`} onError={(event) => { event.currentTarget.style.display = "none"; }} />}
          <small>{nowPlaying.source}</small>
        </div>
        <div className="now-playing">
          <span className="section-label">PLAYING ON {nowPlaying.source.toUpperCase()}</span>
          <h2>{nowPlaying.title}</h2>
          <p>{nowPlaying.artist}{nowPlaying.album ? ` · ${nowPlaying.album}` : ""}</p>
          <div className="transport">
            <button onClick={() => changeTrack(-1)} aria-label="Previous track">←</button>
            <button className="play" onClick={togglePlayback} aria-label={nowPlaying.playing ? "Pause" : "Play"}>{nowPlaying.playing ? "Ⅱ" : "▶"}</button>
            <button onClick={() => changeTrack(1)} aria-label="Next track">→</button>
          </div>
        </div>
        <div className="volume-panel">
          <div><span className="section-label">MAC VOLUME</span><strong>{volume}<small>%</small></strong></div>
          <input aria-label="Mac volume" type="range" min="0" max="100" value={volume} onChange={(event) => setVolumeLevel(Number(event.target.value))} />
          <p><span className={`pulse ${controlMode === "Volume grabbed" ? "active" : ""}`} />{controlMode === "Volume grabbed" ? "CHANGING VOLUME" : "VOLUME LOCKED"}</p>
        </div>
      </section>

      <section className="gesture-guide">
        <div className="guide-heading"><p className="eyebrow">CONTROL MAP</p><h2>MEET THE CONTROL.<br />THEN GLIDE.</h2></div>
        <div className="gesture-grid">
          <article><span className="number">01</span><span className="move-icon">☝</span><h3>TOUCH + GLIDE</h3><p>Meet the volume handle with your index point, then move vertically</p></article>
          <article><span className="number">02</span><span className="move-icon">↔</span><h3>SWIPE ZONE</h3><p>Swipe only while TRACK READY is visible</p></article>
          <article><span className="number">03</span><span className="move-icon">☝</span><h3>POINT</h3><p>Move your index cursor onto a media button</p></article>
          <article><span className="number">04</span><span className="move-icon">🤏</span><h3>PINCH</h3><p>Touch thumb to index finger once to press</p></article>
        </div>
      </section>

      <footer><span>HANDWAVE / LOCAL MAC CONTROL</span><span>CAMERA PROCESSING STAYS IN YOUR BROWSER</span></footer>
    </main>
  );
}
