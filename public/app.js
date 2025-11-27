const scriptEl = document.getElementById('script');
const generateBtn = document.getElementById('generate');
const previewBtn = document.getElementById('preview');
const recordBtn = document.getElementById('record');
const downloadBtn = document.getElementById('download');
const scenesEl = document.getElementById('scenes');
const canvas = document.getElementById('stage');
const ctx = canvas.getContext('2d');

let scenes = [];
let lastRecording = null;

function splitIntoScenes(text) {
  // Split by newline or sentence enders, keep short non-empty ones
  const raw = text.split(/\n+/).map(s => s.trim()).join(' ');
  const pieces = raw.split(/(?<=[.?!])\s+/);
  return pieces
    .map(s => s.trim())
    .filter(s => s.length > 0);
}

function buildScenesFromScript(text) {
  const sentences = splitIntoScenes(text);
  const out = sentences.map((s, i) => ({
    id: i,
    text: s,
    duration: Math.max(3, Math.min(6, Math.ceil(s.split(' ').length / 2))),
    bg: pickColor(i),
    style: pickStyle(i)
  }));
  return out;
}

function pickColor(i) {
  const palette = ['#a0d8ff','#ffd9a8','#d6f5d6','#f3c6ff','#fff2a6'];
  return palette[i % palette.length];
}

function pickStyle(i) {
  const styles = ['typewriter','float','zoom'];
  return styles[i % styles.length];
}

function renderStoryboardList() {
  scenesEl.innerHTML = '';
  scenes.forEach(s => {
    const div = document.createElement('div');
    div.className = 'scene-item';
    div.innerHTML = `<strong>Scene ${s.id+1}</strong><small>${s.text}</small><small>Duration: ${s.duration}s • Style: ${s.style}</small>`;
    scenesEl.appendChild(div);
  });
}

// Animation engine: draws scenes sequentially to canvas using requestAnimationFrame
async function playScenes(withTTS=true) {
  if (scenes.length === 0) return;

  // If requested, speak each sentence sequentially using SpeechSynthesis
  let synth = window.speechSynthesis;
  let ttsEnabled = withTTS && !!synth;

  for (let i = 0; i < scenes.length; ++i) {
    const scene = scenes[i];
    const start = performance.now();
    const durMs = scene.duration * 1000;

    let typed = '';
    let lastTick = start;

    // Setup optional TTS utterance
    let utter = null;
    if (ttsEnabled) {
      utter = new SpeechSynthesisUtterance(scene.text);
      utter.rate = 1;
      // Start speaking slightly after animation begins to sync
      setTimeout(() => { window.speechSynthesis.speak(utter); }, 200);
    }

    // Animate for the scene duration
    await new Promise(resolve => {
      function frame(now) {
        const t = Math.min(1, (now - start) / durMs);
        drawScene(scene, t, typed);

        // For typewriter style, gradually reveal text
        if (scene.style === 'typewriter') {
          const totalChars = scene.text.length;
          const chars = Math.floor(totalChars * t);
          typed = scene.text.slice(0, chars);
        }

        if (now - start < durMs) {
          requestAnimationFrame(frame);
        } else {
          // ensure final frame draws full text
          drawScene(scene, 1, scene.text);
          // stop TTS utterance for safety if still playing
          if (utter && window.speechSynthesis.speaking) {
            // let it finish naturally; do not cancel automatically to avoid truncation
          }
          resolve();
        }
      }
      requestAnimationFrame(frame);
    });
  }
}

function drawScene(scene, t, currentText) {
  const w = canvas.width, h = canvas.height;
  ctx.clearRect(0,0,w,h);

  // background
  ctx.fillStyle = scene.bg;
  ctx.fillRect(0,0,w,h);

  // Some decorative moving shapes
  // Circle that floats in from left
  const cx = Math.round((t * 1.2 - 0.1) * w);
  const cy = Math.round(h * 0.25 + Math.sin(t * Math.PI * 2) * 30);
  ctx.fillStyle = 'rgba(255,255,255,0.6)';
  ctx.beginPath();
  ctx.arc(cx, cy, 60, 0, Math.PI*2);
  ctx.fill();

  // Animated title text
  ctx.fillStyle = '#123';
  ctx.font = `${40 + Math.round(8 * (scene.style === 'zoom' ? (0.5 + 0.5 * t) : 1))}px Arial`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';

  const textToDraw = (scene.style === 'typewriter' ? currentText : scene.text);

  // If float style, wobble position
  let textY = h * 0.6 + (scene.style === 'float' ? Math.sin(t * Math.PI * 2) * 8 : 0);

  // Wrap text
  wrapText(ctx, textToDraw, w/2, textY, w - 160, 36);
}

function wrapText(ctx, text, x, y, maxWidth, lineHeight) {
  if (!text) return;
  const words = text.split(' ');
  let line = '';
  let curY = y - lineHeight; // start a little higher

  for (let n = 0; n < words.length; n++) {
    const testLine = line + words[n] + ' ';
    const metrics = ctx.measureText(testLine);
    const testWidth = metrics.width;
    if (testWidth > maxWidth && n > 0) {
      curY += lineHeight;
      ctx.fillText(line, x, curY);
      line = words[n] + ' ';
    } else {
      line = testLine;
    }
  }
  curY += lineHeight;
  ctx.fillText(line, x, curY);
}

// Recording: capture canvas animation to WebM using MediaRecorder
async function recordScenes() {
  if (scenes.length === 0) return;

  const fps = 30;
  const stream = canvas.captureStream(fps);
  // NOTE: browser SpeechSynthesis audio is not easily capturable; for now record canvas-only video.

  const mime = 'video/webm;codecs=vp9';
  const recorder = new MediaRecorder(stream, { mimeType: mime });
  const chunks = [];
  recorder.ondataavailable = e => { if (e.data && e.data.size) chunks.push(e.data); };

  recorder.onstop = async () => {
    const blob = new Blob(chunks, { type: mime });
    lastRecording = blob;
    downloadBtn.disabled = false;
    downloadBtn.onclick = () => {
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'animation.webm';
      a.click();
      URL.revokeObjectURL(url);
    };
  };

  recorder.start();
  // Play all scenes while recording
  await playScenes(false); // don't trigger TTS during recording (audio capture not wired)
  // give a short tail
  await new Promise(r => setTimeout(r, 200));
  recorder.stop();
}

// UI wiring
generateBtn.addEventListener('click', () => {
  scenes = buildScenesFromScript(scriptEl.value || '');
  renderStoryboardList();
});

previewBtn.addEventListener('click', async () => {
  if (scenes.length === 0) scenes = buildScenesFromScript(scriptEl.value || '');
  renderStoryboardList();
  await playScenes(true);
});

recordBtn.addEventListener('click', async () => {
  if (scenes.length === 0) scenes = buildScenesFromScript(scriptEl.value || '');
  renderStoryboardList();
  downloadBtn.disabled = true;
  await recordScenes();
});

// initialize with default scenes
scenes = buildScenesFromScript(scriptEl.value || '');
renderStoryboardList();
// draw first scene as placeholder
if (scenes[0]) drawScene(scenes[0], 0, '');

// Expose some helpers for debug
window._tdag = { scenes, buildScenesFromScript };
