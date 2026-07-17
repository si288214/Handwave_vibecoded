# Handwave

Control your Mac's volume and active Spotify or Music playback with hand gestures.

## Run locally

Requirements: macOS and Node.js 22 or newer.

```bash
npm install
npm run local
```

Open the local URL printed in the terminal (normally `http://localhost:3001`),
click **Start Camera**, and allow camera access.

`npm run local` starts both the camera app and a loopback-only bridge at
`127.0.0.1:4312`. The bridge accepts requests only from the local Handwave app
and uses macOS AppleScript for volume and media commands.

## Gestures

- Move into the on-camera volume rail, pinch thumb and index finger, then move
  vertically: set Mac output volume. Release the pinch to lock it.
- Swipe right or left inside the on-camera track zone: next or previous track
  in Spotify or Music.
- Point your index fingertip at Go Back, Play/Pause, or Skip, then touch thumb
  to index finger once to press the virtual button.

macOS may ask whether Terminal can control Spotify or Music the first time a
media gesture is used. Choose **Allow**. Some HDMI, AirPlay, and external audio
interfaces manage volume independently of macOS.

## Other commands

```bash
npm run build
npm run dev
```

Use `npm run dev` only when the Mac volume/media bridge is not needed.
