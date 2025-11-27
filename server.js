const express = require('express');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { spawn } = require('child_process');
const puppeteer = require('puppeteer');
const gtts = require('google-tts-api');
const { promisify } = require('util');
const writeFile = promisify(fs.writeFile);
const { randomUUID } = require('crypto');

const app = express();
const PORT = process.env.PORT || 3000;

app.use(express.json({ limit: '50mb' }));
app.use(express.static(path.join(__dirname, 'public')));

app.get('/health', (req, res) => res.json({status: 'ok'}));

// Helper: probe audio duration using ffprobe (returns seconds float)
async function probeAudioDuration(filePath) {
  return new Promise((resolve, reject) => {
    const ffprobe = spawn('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=nw=1:nk=1', filePath]);
    let out = '';
    ffprobe.stdout.on('data', d => out += d.toString());
    ffprobe.on('close', code => {
      if (code !== 0) return reject(new Error('ffprobe failed'));
      const v = parseFloat(out.trim());
      if (isNaN(v)) return reject(new Error('ffprobe returned NaN'));
      resolve(v);
    });
    ffprobe.on('error', reject);
  });
}

// Helper: generate TTS MP3 from text (writes filePath)
async function generateTTS(text, filePath) {
  const base64 = await gtts.getAudioBase64(text, { lang: 'en', slow: false });
  await writeFile(filePath, Buffer.from(base64, 'base64'));
  return filePath;
}

// Helper: concat audio files (mp3) into one mp3 using ffmpeg
async function concatAudioFiles(listPaths, outPath) {
  const listFile = path.join(os.tmpdir(), `tdag-list-${Date.now()}.txt`);
  const contents = listPaths.map(p => `file '${p.replace(/\\/g, '\\\\')}'`).join('\n');
  await writeFile(listFile, contents);
  return new Promise((resolve, reject) => {
    const args = ['-y', '-f', 'concat', '-safe', '0', '-i', listFile, '-c:a', 'libmp3lame', '-b:a', '192k', outPath];
    const ff = spawn('ffmpeg', args, { stdio: ['ignore','inherit','inherit'] });
    ff.on('close', code => {
      try { fs.unlinkSync(listFile); } catch (e) {}
      code === 0 ? resolve(outPath) : reject(new Error('ffmpeg concat failed'));
    });
    ff.on('error', err => {
      try { fs.unlinkSync(listFile); } catch (e) {}
      reject(err);
    });
  });
}

// === Immediate render endpoint (streams MP4 back) ===
app.post('/render', async (req, res) => {
  const { script = '', fps = 30, width = 1280, height = 720 } = req.body || {};

  let browser;
  try {
    browser = await puppeteer.launch({ args: ['--no-sandbox','--disable-setuid-sandbox'] });
    const page = await browser.newPage();
    await page.setViewport({ width: Number(width), height: Number(height) });

    const url = `http://localhost:${PORT}/render.html`;
    await page.goto(url, { waitUntil: 'networkidle2' });
    await page.waitForFunction('window.rendererReady === true', { timeout: 5000 });

    const scenes = await page.evaluate(scriptText => window.buildScenesFromScript(scriptText), script);

    // generate per-scene TTS and set durations to audio length (min 3s)
    const perSceneAudio = [];
    for (let i = 0; i < scenes.length; ++i) {
      const s = scenes[i];
      try {
        const p = path.join(os.tmpdir(), `tdag-scene-${Date.now()}-${i}.mp3`);
        await generateTTS(s.text, p);
        perSceneAudio.push(p);
        const dur = await probeAudioDuration(p).catch(() => null);
        if (dur && typeof dur === 'number') s.duration = Math.max(3, Math.round(dur));
      } catch (e) {
        console.warn('TTS failed for scene', i, e && e.message);
      }
    }

    // concat audio files into one audioPath if present
    let audioPath = null;
    if (perSceneAudio.length > 0) {
      audioPath = path.join(os.tmpdir(), `tdag-tts-${Date.now()}.mp3`);
      await concatAudioFiles(perSceneAudio, audioPath);
    }

    // Build ffmpeg args for streaming with optional audio
    const ffmpegArgs = ['-hide_banner','-loglevel','error','-f','image2pipe','-r',String(fps),'-i','-'];
    if (audioPath) {
      ffmpegArgs.push('-i', audioPath);
      ffmpegArgs.push('-c:v','libx264','-pix_fmt','yuv420p','-preset','veryfast','-c:a','aac','-b:a','192k','-shortest','-movflags','frag_keyframe+empty_moov+faststart','-f','mp4','-');
    } else {
      ffmpegArgs.push('-c:v','libx264','-pix_fmt','yuv420p','-preset','veryfast','-movflags','frag_keyframe+empty_moov+faststart','-f','mp4','-');
    }

    const ffmpeg = spawn('ffmpeg', ffmpegArgs, { stdio: ['pipe','pipe','inherit'] });

    // stream ffmpeg stdout to response
    res.setHeader('Content-Type', 'video/mp4');
    res.setHeader('Content-Disposition', 'attachment; filename="render.mp4"');
    ffmpeg.stdout.pipe(res);

    // feed frames
    const totalDurationMs = scenes.reduce((acc, s) => acc + (s.duration || 3) * 1000, 0);
    const totalFrames = Math.ceil((totalDurationMs / 1000) * fps);

    for (let i = 0; i < totalFrames; i++) {
      const tMs = Math.min(totalDurationMs, Math.round(i * (1000 / fps)));
      await page.evaluate(ts => window.renderAt(ts), tMs);
      const png = await page.screenshot({ type: 'png' });
      const ok = ffmpeg.stdin.write(png);
      if (!ok) await new Promise(resolve => ffmpeg.stdin.once('drain', resolve));
    }
    ffmpeg.stdin.end();

    await new Promise((resolve, reject) => {
      ffmpeg.on('close', code => resolve());
      ffmpeg.on('error', err => reject(err));
    });

    // cleanup
    if (audioPath) try { fs.unlinkSync(audioPath); } catch (e) {}
    for (const p of perSceneAudio) try { fs.unlinkSync(p); } catch (e) {}

    await page.close();
    await browser.close();
  } catch (err) {
    console.error('Render error', err);
    try { if (browser) await browser.close(); } catch (e) {}
    if (!res.headersSent) res.status(500).json({ error: String(err) });
  }
});

// === Background async job API ===
const jobs = new Map();

async function renderJobToFile({ script, fps = 30, width = 1280, height = 720, outPath }) {
  let browser;
  try {
    browser = await puppeteer.launch({ args: ['--no-sandbox','--disable-setuid-sandbox'] });
    const page = await browser.newPage();
    await page.setViewport({ width: Number(width), height: Number(height) });
    const url = `http://localhost:${PORT}/render.html`;
    await page.goto(url, { waitUntil: 'networkidle2' });
    await page.waitForFunction('window.rendererReady === true', { timeout: 5000 });

    const scenes = await page.evaluate(scriptText => window.buildScenesFromScript(scriptText), script);

    // per-scene TTS and duration probing
    const perSceneAudio = [];
    for (let i = 0; i < scenes.length; ++i) {
      const s = scenes[i];
      try {
        const p = path.join(os.tmpdir(), `tdag-scene-${Date.now()}-${i}.mp3`);
        await generateTTS(s.text, p);
        perSceneAudio.push(p);
        const dur = await probeAudioDuration(p).catch(() => null);
        if (dur && typeof dur === 'number') s.duration = Math.max(3, Math.round(dur));
      } catch (e) {
        console.warn('TTS failed for scene', i, e && e.message);
      }
    }

    let audioPath = null;
    if (perSceneAudio.length > 0) {
      audioPath = path.join(os.tmpdir(), `tdag-tts-${Date.now()}.mp3`);
      await concatAudioFiles(perSceneAudio, audioPath);
    }

    // Build ffmpeg args to write outPath (a real file path)
    const ffmpegArgs = ['-hide_banner','-loglevel','error','-f','image2pipe','-r',String(fps),'-i','-'];
    if (audioPath) ffmpegArgs.push('-i', audioPath);
    ffmpegArgs.push('-c:v','libx264','-pix_fmt','yuv420p','-preset','veryfast');
    if (audioPath) ffmpegArgs.push('-c:a','aac','-b:a','192k','-shortest');
    ffmpegArgs.push('-movflags','frag_keyframe+empty_moov+faststart', outPath);

    const ffmpeg = spawn('ffmpeg', ffmpegArgs, { stdio: ['pipe','inherit','inherit'] });

    const totalDurationMs = scenes.reduce((acc, s) => acc + (s.duration || 3) * 1000, 0);
    const totalFrames = Math.ceil((totalDurationMs / 1000) * fps);

    for (let i = 0; i < totalFrames; i++) {
      const tMs = Math.min(totalDurationMs, Math.round(i * (1000 / fps)));
      await page.evaluate(ts => window.renderAt(ts), tMs);
      const png = await page.screenshot({ type: 'png' });
      const ok = ffmpeg.stdin.write(png);
      if (!ok) await new Promise(resolve => ffmpeg.stdin.once('drain', resolve));
    }

    ffmpeg.stdin.end();

    await new Promise((resolve, reject) => {
      ffmpeg.on('close', code => resolve());
      ffmpeg.on('error', err => reject(err));
    });

    if (audioPath) try { fs.unlinkSync(audioPath); } catch (e) {}
    for (const p of perSceneAudio) try { fs.unlinkSync(p); } catch (e) {}

    await page.close();
    await browser.close();
    return outPath;
  } catch (err) {
    try { if (browser) await browser.close(); } catch (e) {}
    throw err;
  }
}

app.post('/render-job', (req, res) => {
  const { script = '', fps = 30, width = 1280, height = 720 } = req.body || {};
  const id = randomUUID();
  const outPath = path.join(os.tmpdir(), `tdag-render-${id}.mp4`);
  const job = { id, status: 'queued', outPath, error: null, created: Date.now() };
  jobs.set(id, job);

  (async () => {
    job.status = 'running';
    try {
      await renderJobToFile({ script, fps, width, height, outPath });
      job.status = 'done';
      job.finished = Date.now();
    } catch (err) {
      job.status = 'error';
      job.error = String(err);
    }
  })();

  res.json({ id, status: job.status });
});

app.get('/render-job/:id/status', (req, res) => {
  const job = jobs.get(req.params.id);
  if (!job) return res.status(404).json({ error: 'not found' });
  res.json({ id: job.id, status: job.status, error: job.error, created: job.created, finished: job.finished || null });
});

app.get('/render-job/:id/download', (req, res) => {
  const job = jobs.get(req.params.id);
  if (!job) return res.status(404).json({ error: 'not found' });
  if (job.status !== 'done') return res.status(400).json({ error: 'not ready' });
  res.download(job.outPath, `render-${job.id}.mp4`, err => {
    if (err) console.error('Download error', err);
    // Optionally cleanup after download
  });
});

app.listen(PORT, () => {
  console.log(`Server running at http://localhost:${PORT}`);
  console.log('Endpoints: POST /render (stream), POST /render-job (enqueue) — requires ffmpeg & ffprobe on PATH');
});
