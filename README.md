# Text-Driven Educational Animation (Node + Browser)

This project is a minimal implementation of a text-driven animation/video generator using Node.js (Express) for static file serving and a browser-based renderer using HTML5 Canvas + MediaRecorder. It purposefully avoids Python.

Features
- Input lesson/script text; each sentence becomes a scene.
- Simple animated scenes rendered on `<canvas>` with three styles (typewriter, float, zoom).
- Preview with browser `SpeechSynthesis` (TTS) for narration.
- Export video (WebM) by recording the canvas via `MediaRecorder`.

Limitations
- Browser TTS (SpeechSynthesis) audio is not captured into the exported WebM in most browsers. For finished videos with audio you can:
  - Use an external TTS to produce an audio file and mux with the WebM using `ffmpeg`.
  - Or record system audio + tab using a screen recorder.

Getting started (Windows PowerShell)

1. Install Node.js (v16+ recommended) if you don't have it.
2. In PowerShell, run:

```powershell
cd "c:\Users\pranj\OneDrive\Documents\Desktop\Hackathon"
npm install
npm start
```

3. Open `http://localhost:3000` in a modern Chromium-based browser (Chrome, Edge, or Firefox).
4. Paste your lesson text, click `Generate Storyboard`, then `Preview` to see and hear it, or `Record Video` to export a `animation.webm` file.

Next steps / improvements you may want
- Integrate cloud TTS (Google, Azure, AWS) server-side and mux audio into video with `ffmpeg`.
- Add richer animations, assets, and a timeline editor.
- Add server-side video rendering (e.g., headless Chromium) to produce final MP4 files.

Server-side MP4 rendering (headless Chromium)
- This project includes a `POST /render` endpoint that uses Puppeteer (headless Chromium) together with `ffmpeg` to produce deterministic MP4 exports from a script.
- Example POST JSON body:

```json
{
  "script": "Your lesson text here.",
  "fps": 30,
  "width": 1280,
  "height": 720
}
```

- The endpoint streams the MP4 back as the response. Requirements:
  - `ffmpeg` installed and available on your PATH.
  - Puppeteer is installed via `npm install` (the package is included in `package.json`).

To render, POST the JSON to `http://localhost:3000/render` and the server will return the MP4 as the response body.

Async job API
- You can enqueue background render jobs instead of blocking the HTTP request by calling `POST /render-job`.
- Example request body (JSON):

```json
{
  "script": "Your lesson text here.",
  "fps": 30,
  "width": 1280,
  "height": 720
}
```

- Response: `{ "id": "<job-id>", "status": "queued" }`
- Check status: `GET /render-job/<job-id>/status` returns `{ id, status, error, created, finished }`.
- When `status` is `done`, download the produced MP4 at: `GET /render-job/<job-id>/download`.

This mode stores MP4s in the OS temporary folder. For production, replace in-memory `jobs` and temp-file storage with a persistent queue (Redis, database) and cloud storage (S3) for larger workloads.

If you'd like, I can:
- Add server-side TTS and `ffmpeg` muxing (requires installing `ffmpeg`).
- Improve scene layout and include example images/icons.
- Convert this into a full SPA with scene editor and per-scene timings.

