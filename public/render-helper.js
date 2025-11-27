// render-helper.js
// Minimal deterministic renderer exposed to Puppeteer for frame-by-frame rendering

(function(){
  const canvas = document.getElementById('stage');
  const ctx = canvas.getContext('2d');

  function splitIntoScenes(text) {
    const raw = (text || '').split(/\n+/).map(s => s.trim()).join(' ');
    const pieces = raw.split(/(?<=[.?!])\s+/);
    return pieces.map(s => s.trim()).filter(s => s.length > 0);
  }

  function pickColor(i) {
    const palette = ['#a0d8ff','#ffd9a8','#d6f5d6','#f3c6ff','#fff2a6'];
    return palette[i % palette.length];
  }

  function pickStyle(i) {
    const styles = ['typewriter','float','zoom'];
    return styles[i % styles.length];
  }

  window.buildScenesFromScript = function(text) {
    const sentences = splitIntoScenes(text);
    return sentences.map((s,i) => ({ id: i, text: s, duration: Math.max(3, Math.min(6, Math.ceil(s.split(' ').length / 2))), bg: pickColor(i), style: pickStyle(i) }));
  };

  function wrapText(ctx, text, x, y, maxWidth, lineHeight) {
    if (!text) return;
    const words = text.split(' ');
    let line = '';
    let curY = y - lineHeight;
    for (let n = 0; n < words.length; n++) {
      const testLine = line + words[n] + ' ';
      const testWidth = ctx.measureText(testLine).width;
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

  function drawScene(scene, t, currentText) {
    const w = canvas.width, h = canvas.height;
    ctx.clearRect(0,0,w,h);
    ctx.fillStyle = scene.bg;
    ctx.fillRect(0,0,w,h);

    // decorative
    const cx = Math.round((t * 1.2 - 0.1) * w);
    const cy = Math.round(h * 0.25 + Math.sin(t * Math.PI * 2) * 30);
    ctx.fillStyle = 'rgba(255,255,255,0.6)';
    ctx.beginPath();
    ctx.arc(cx, cy, 60, 0, Math.PI*2);
    ctx.fill();

    ctx.fillStyle = '#123';
    ctx.font = `${40 + Math.round(8 * (scene.style === 'zoom' ? (0.5 + 0.5 * t) : 1))}px Arial`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    const textToDraw = (scene.style === 'typewriter' ? currentText : scene.text);
    let textY = h * 0.6 + (scene.style === 'float' ? Math.sin(t * Math.PI * 2) * 8 : 0);
    wrapText(ctx, textToDraw, w/2, textY, w - 160, 36);
  }

  // Render at absolute timestamp tMs (ms from start of scenes)
  window.renderAt = function(tMs) {
    // Need scenes to be set via buildScenesFromScript first
    if (!window._scenes || window._scenes.length === 0) return;
    const scenes = window._scenes;
    let cursor = 0;
    for (let i=0;i<scenes.length;i++) {
      const dur = (scenes[i].duration || 3) * 1000;
      if (tMs < cursor + dur) {
        const tInScene = (tMs - cursor) / dur; // 0..1
        // For typewriter, calculate typed text
        let typed = '';
        if (scenes[i].style === 'typewriter') {
          const totalChars = scenes[i].text.length;
          const chars = Math.floor(totalChars * tInScene);
          typed = scenes[i].text.slice(0, chars);
        }
        drawScene(scenes[i], tInScene, typed);
        return;
      }
      cursor += dur;
    }
    // if beyond last, draw last scene final frame
    const last = scenes[scenes.length-1];
    drawScene(last, 1, last.text);
  };

  // Helper: when called, build scenes and store them
  window.buildAndSet = function(text) {
    window._scenes = window.buildScenesFromScript(text || '');
    return window._scenes;
  };

})();
