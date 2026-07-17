"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { FilesetResolver, HandLandmarker } from "@mediapipe/tasks-vision";

type Landmark = { x: number; y: number; z: number };
type Gesture = "No hand" | "Open palm" | "Fist" | "Tracking";
type Action = "Ready" | "Volume up" | "Volume down" | "Next track" | "Previous track" | "Rock ready" | "Paused" | "Playing";

const tracks = [
  { title: "Neon Current", artist: "Handwave Sessions", color: "#ff6b35", notes: [220, 277.18, 329.63, 415.3] },
  { title: "Soft Focus", artist: "Handwave Sessions", color: "#e8ff56", notes: [196, 246.94, 293.66, 369.99] },
  { title: "Night Drive", artist: "Handwave Sessions", color: "#67e8f9", notes: [174.61, 220, 261.63, 329.63] },
];

function HandIcon({ open = true }: { open?: boolean }) {
  return <span aria-hidden="true" className="gesture-emoji">{open ? "✋" : "✊"}</span>;
}

export default function Home() {
  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const rafRef = useRef<number | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const audioRef = useRef<AudioContext | null>(null);
  const masterRef = useRef<GainNode | null>(null);
  const timerRef = useRef<number | null>(null);
  const stepRef = useRef(0);
  const volumeRef = useRef(62);
  const playingRef = useRef(true);
  const trackRef = useRef(0);
  const motionRef = useRef<{ x: number; y: number; time: number }[]>([]);
  const poseRef = useRef<{ name: Gesture; frames: number }>({ name: "No hand", frames: 0 });
  const cooldownRef = useRef({ swipe: 0, pose: 0 });
  const rockSequenceRef = useRef({ armedUntil: 0 });
  const macVolumeRef = useRef({ sentAt: 0, value: -1 });

  const [enabled, setEnabled] = useState(false);
  const [loading, setLoading] = useState(false);
  const [startupStep, setStartupStep] = useState("Loading hand tracker");
  const [error, setError] = useState("");
  const [gesture, setGesture] = useState<Gesture>("No hand");
  const [action, setAction] = useState<Action>("Ready");
  const [volume, setVolume] = useState(62);
  const [playing, setPlaying] = useState(true);
  const [trackIndex, setTrackIndex] = useState(0);
  const [handPosition, setHandPosition] = useState({ x: 50, y: 50 });
  const [macBridge, setMacBridge] = useState<"connected" | "offline">("offline");

  const sendMacCommand = useCallback(async (path: string, payload?: object) => {
    try {
      const response = await fetch(`http://127.0.0.1:4312${path}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload ?? {}),
      });
      if (!response.ok) throw new Error("Mac bridge rejected command");
      setMacBridge("connected");
    } catch {
      setMacBridge("offline");
    }
  }, []);

  const setVolumeLevel = useCallback((next: number, fromGesture = false) => {
    const value = Math.max(0, Math.min(100, Math.round(next)));
    const previous = volumeRef.current;
    if (Math.abs(value - previous) < 2) return;
    volumeRef.current = value;
    setVolume(value);
    if (masterRef.current && audioRef.current) {
      masterRef.current.gain.setTargetAtTime(value / 100, audioRef.current.currentTime, 0.06);
    }
    const now = performance.now();
    if (now - macVolumeRef.current.sentAt > 110 && value !== macVolumeRef.current.value) {
      macVolumeRef.current = { sentAt: now, value };
      void sendMacCommand("/volume", { volume: value });
    }
    if (fromGesture) setAction(value > previous ? "Volume up" : "Volume down");
  }, [sendMacCommand]);

  const setPlayback = useCallback((next: boolean) => {
    if (playingRef.current === next) return;
    playingRef.current = next;
    setPlaying(next);
    setAction(next ? "Playing" : "Paused");
    if (masterRef.current && audioRef.current) {
      masterRef.current.gain.setTargetAtTime(next ? volumeRef.current / 100 : 0, audioRef.current.currentTime, 0.08);
    }
  }, []);

  const changeTrack = useCallback((direction: number) => {
    const next = (trackRef.current + direction + tracks.length) % tracks.length;
    trackRef.current = next;
    stepRef.current = 0;
    setTrackIndex(next);
    setAction(direction > 0 ? "Next track" : "Previous track");
    void sendMacCommand(direction > 0 ? "/media/next" : "/media/previous");
  }, [sendMacCommand]);

  const startAudio = useCallback(async () => {
    if (!audioRef.current) {
      const context = new AudioContext();
      const master = context.createGain();
      master.gain.value = volumeRef.current / 100;
      master.connect(context.destination);
      audioRef.current = context;
      masterRef.current = master;

      const playNote = () => {
        if (!audioRef.current || !masterRef.current || !playingRef.current) return;
        const ctx = audioRef.current;
        const track = tracks[trackRef.current];
        const frequency = track.notes[stepRef.current % track.notes.length];
        stepRef.current += 1;
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        const filter = ctx.createBiquadFilter();
        osc.type = "triangle";
        osc.frequency.value = frequency;
        filter.type = "lowpass";
        filter.frequency.value = 1150;
        gain.gain.setValueAtTime(0.0001, ctx.currentTime);
        gain.gain.exponentialRampToValueAtTime(0.14, ctx.currentTime + 0.025);
        gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 0.62);
        osc.connect(filter).connect(gain).connect(masterRef.current);
        osc.start();
        osc.stop(ctx.currentTime + 0.65);
      };
      playNote();
      timerRef.current = window.setInterval(playNote, 430);
    }
    await audioRef.current.resume();
  }, []);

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
    landmarks.forEach((point, i) => {
      ctx.beginPath();
      ctx.arc((1 - point.x) * width, point.y * height, i === 9 ? 7 : 4, 0, Math.PI * 2);
      ctx.fill();
    });
  }, []);

  const processHand = useCallback((landmarks: Landmark[]) => {
    const now = performance.now();
    const x = 1 - landmarks[9].x;
    const y = landmarks[9].y;
    setHandPosition({ x: x * 100, y: y * 100 });
    drawHand(landmarks);

    const palm = Math.hypot(landmarks[0].x - landmarks[9].x, landmarks[0].y - landmarks[9].y);
    const tips = [8, 12, 16, 20];
    const extended = tips.filter((tip) => Math.hypot(landmarks[tip].x - landmarks[0].x, landmarks[tip].y - landmarks[0].y) > palm * 1.55).length;
    const pose: Gesture = extended >= 3 ? "Open palm" : extended === 0 ? "Fist" : "Tracking";
    setGesture(pose);

    if (poseRef.current.name === pose) poseRef.current.frames += 1;
    else poseRef.current = { name: pose, frames: 1 };

    if (poseRef.current.frames === 7 && now > cooldownRef.current.pose) {
      if (pose === "Fist") {
        rockSequenceRef.current.armedUntil = now + 2200;
        setAction("Rock ready");
      } else if (pose === "Open palm" && now <= rockSequenceRef.current.armedUntil) {
        setPlayback(!playingRef.current);
        void sendMacCommand("/media/toggle");
        rockSequenceRef.current.armedUntil = 0;
        cooldownRef.current.pose = now + 1200;
      }
    }

    setVolumeLevel(((0.82 - y) / 0.67) * 100, true);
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
  }, [changeTrack, drawHand, sendMacCommand, setPlayback, setVolumeLevel]);

  const enable = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      await startAudio();
      setStartupStep("Waiting for camera permission");
      if (!navigator.mediaDevices?.getUserMedia) {
        throw new Error("Camera access is not available in this browser. Open the app in Chrome, Edge, or Safari.");
      }
      let stream: MediaStream;
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "user", width: 1280, height: 720 }, audio: false });
      } catch (cameraError) {
        const name = cameraError instanceof DOMException ? cameraError.name : "";
        if (name === "NotAllowedError" || name === "PermissionDeniedError") {
          throw new Error("Camera permission is blocked. Allow camera access for localhost in your browser settings, then try again.");
        }
        if (name === "NotFoundError" || name === "DevicesNotFoundError") {
          throw new Error("No camera was found. Connect or enable a camera, then try again.");
        }
        if (name === "NotReadableError" || name === "TrackStartError") {
          throw new Error("Your camera is busy in another app. Close the other camera app, then try again.");
        }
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
        landmarker = await HandLandmarker.createFromOptions(fileset, {
          ...options,
          baseOptions: { ...options.baseOptions, delegate: "CPU" },
        });
      }
      setEnabled(true);
      setAction("Playing");
      const detect = () => {
        const video = videoRef.current;
        const canvas = canvasRef.current;
        if (!video) return;
        const result = landmarker.detectForVideo(video, performance.now());
        if (result.landmarks?.[0]) processHand(result.landmarks[0]);
        else {
          setGesture("No hand");
          const ctx = canvas?.getContext("2d");
          if (ctx && canvas) ctx.clearRect(0, 0, canvas.width, canvas.height);
        }
        rafRef.current = requestAnimationFrame(detect);
      };
      detect();
    } catch (cause) {
      console.error(cause);
      streamRef.current?.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
      const message = cause instanceof Error && cause.message
        ? cause.message
        : "Hand tracking could not start. Reload the page and try again.";
      setError(message);
    } finally {
      setLoading(false);
    }
  }, [processHand, startAudio]);

  useEffect(() => {
    fetch("http://127.0.0.1:4312/health")
      .then((response) => setMacBridge(response.ok ? "connected" : "offline"))
      .catch(() => setMacBridge("offline"));
    return () => {
      if (rafRef.current) cancelAnimationFrame(rafRef.current);
      if (timerRef.current) window.clearInterval(timerRef.current);
      streamRef.current?.getTracks().forEach((track) => track.stop());
      void audioRef.current?.close();
    };
  }, []);

  const track = tracks[trackIndex];

  return (
    <main className="app-shell" style={{ "--accent": track.color } as React.CSSProperties}>
      <nav className="topbar">
        <a className="brand" href="#top" aria-label="Handwave home"><span className="brand-mark">H</span> HANDWAVE</a>
        <div className={`status-pill ${enabled ? "active" : ""}`}><span />{enabled ? "CAMERA LIVE" : "CAMERA OFF"}</div>
      </nav>

      <section className="hero" id="top">
        <div className="intro">
          <p className="eyebrow">YOUR HAND IS THE REMOTE</p>
          <h1>MOVE THE<br />MUSIC.</h1>
          <p className="lede">Raise and drop your hand to control your Mac. Swipe tracks, then make rock → paper to toggle playback.</p>
          {!enabled && <button className="primary" onClick={enable} disabled={loading}>{loading ? "STARTING…" : "START CAMERA"}<span>↗</span></button>}
          {error && <p className="error" role="alert">{error}</p>}
        </div>

        <div className="camera-card">
          <video ref={videoRef} muted playsInline aria-label="Live camera feed" />
          <canvas ref={canvasRef} aria-hidden="true" />
          {!enabled && <div className="camera-empty"><div className="viewfinder" /><HandIcon /><strong>{loading ? startupStep.toUpperCase() : "CAMERA PREVIEW"}</strong><span>{loading ? (startupStep.includes("permission") ? "Choose Allow in your browser" : "This can take a moment") : "Start to allow camera access"}</span></div>}
          <div className="corner-label">LIVE / 01</div>
          {enabled && <div className="hand-dot" style={{ left: `${handPosition.x}%`, top: `${handPosition.y}%` }} />}
          <div className="gesture-readout"><span>GESTURE</span><strong>{gesture.toUpperCase()}</strong></div>
        </div>
      </section>

      <section className="control-deck" aria-label="Music controls">
        <div className="album" aria-hidden="true"><div className="album-orbit" /><span>HW</span></div>
        <div className="now-playing">
          <span className="section-label">NOW PLAYING</span>
          <h2>{track.title}</h2>
          <p>{track.artist}</p>
          <div className="transport">
            <button onClick={() => changeTrack(-1)} aria-label="Previous track">←</button>
            <button className="play" onClick={() => setPlayback(!playing)} aria-label={playing ? "Pause" : "Play"}>{playing ? "Ⅱ" : "▶"}</button>
            <button onClick={() => changeTrack(1)} aria-label="Next track">→</button>
          </div>
        </div>
        <div className="volume-panel">
          <div><span className="section-label">VOLUME</span><strong>{volume}<small>%</small></strong></div>
          <input aria-label="Volume" type="range" min="0" max="100" value={volume} onChange={(event) => setVolumeLevel(Number(event.target.value))} />
          <p><span className={`pulse ${macBridge === "connected" ? "active" : ""}`} />MAC {macBridge.toUpperCase()} · {action.toUpperCase()}</p>
        </div>
      </section>

      <section className="gesture-guide">
        <div className="guide-heading"><p className="eyebrow">GESTURE CHEAT SHEET</p><h2>NO BUTTONS.<br />JUST INSTINCT.</h2></div>
        <div className="gesture-grid">
          <article><span className="number">01</span><span className="move-icon">↕</span><h3>RAISE / DROP</h3><p>Move vertically to set volume</p></article>
          <article><span className="number">02</span><span className="move-icon">↔</span><h3>SWIPE</h3><p>Left previous · right next</p></article>
          <article><span className="number">03</span><HandIcon open={false} /><h3>ROCK</h3><p>Make a fist to arm playback</p></article>
          <article><span className="number">04</span><HandIcon /><h3>THEN PAPER</h3><p>Open your palm to toggle play / pause</p></article>
        </div>
      </section>

      <footer><span>HANDWAVE / 2026</span><span>CAMERA PROCESSING STAYS IN YOUR BROWSER</span></footer>
    </main>
  );
}
