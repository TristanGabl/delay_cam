const $ = id => document.getElementById(id);
const video = $('live'), slider = $('delay'), cls = document.body.classList;
const FPS = 30;

// Mix with other apps' sound (Spotify keeps playing). The microphone is never opened.
if (navigator.audioSession) navigator.audioSession.type = 'ambient';

let facing = localStorage.facing || 'user';
let stream, clone, feedId = 0, starting = false;

const worker = new Worker('worker.js');
const canvas = $('replay').transferControlToOffscreen();
worker.postMessage({ canvas, fps: FPS }, [canvas]);
worker.onmessage = ({ data }) => {
  if ('wait' in data) { cls.toggle('waiting', data.wait > 0); $('wait').textContent = data.wait || ''; }
  if (data.needFrames) feedFromVideo();
  if (data.error) $('msg').textContent = data.error;
};

function getCamera() {
  if (new URLSearchParams(location.search).has('fake')) return fakeCamera();
  return navigator.mediaDevices.getUserMedia({
    audio: false,
    video: { facingMode: facing, width: { ideal: 1920 }, height: { ideal: 1080 }, frameRate: { ideal: FPS, max: FPS } },
  });
}

async function start() {
  if (starting) return;
  starting = true;
  feedId++;
  stream?.getTracks().forEach(t => t.stop());
  clone?.stop();
  clone = null;
  worker.postMessage({ reset: true });
  try {
    stream = await getCamera();
    $('msg').textContent = '';
    cls.toggle('mirror', facing === 'user');
    video.srcObject = stream;
    updateVideo();
    feed(stream.getVideoTracks()[0]);
  } catch (e) {
    $('msg').textContent = e.name === 'NotAllowedError'
      ? 'No camera access. Allow the camera for this site, then tap.'
      : `Camera failed: ${e.message}. Tap to try again.`;
  }
  starting = false;
}

// Hand the camera to the worker the cheapest way this browser has.
function feed(track) {
  if (window.MediaStreamTrackProcessor) {           // Chrome
    clone = track.clone();
    const { readable } = new MediaStreamTrackProcessor({ track: clone });
    return worker.postMessage({ readable }, [readable]);
  }
  try {                                             // Safari 18+: the track moves into the worker
    const t = track.clone();
    worker.postMessage({ track: t }, [t]);
  } catch { feedFromVideo(); }
}

function feedFromVideo() {                          // older Safari
  const id = ++feedId;
  updateVideo();
  const next = () => video.requestVideoFrameCallback(now => {
    if (id !== feedId) return;
    try {
      const frame = new VideoFrame(video, { timestamp: Math.round(now * 1000) });
      worker.postMessage({ frame }, [frame]);
    } catch {}
    next();
  });
  feedFromVideo.id = id;
  next();
}

// The live video only runs while it is visible (or while it feeds the worker).
function updateVideo() {
  const needed = cls.contains('live') || !cls.contains('clean') || feedFromVideo.id === feedId;
  if (needed) video.play().catch(() => {}); else video.pause();
}

function setDelay() {
  const d = +slider.value;
  $('out').textContent = d.toFixed(1) + ' s';
  cls.toggle('live', d === 0);
  localStorage.delay = d;
  worker.postMessage({ delay: d * 1000 });
  updateVideo();
}

let lock;
async function keepAwake() {
  if (document.hidden || (lock && !lock.released)) return;
  try { lock = await navigator.wakeLock?.request('screen'); } catch {}
}

slider.value = localStorage.delay ?? 5;
slider.oninput = setDelay;
$('bar').onclick = e => e.stopPropagation();
$('flip').onclick = () => { facing = localStorage.facing = facing === 'user' ? 'environment' : 'user'; start(); };
document.onclick = () => {
  keepAwake();
  if ($('msg').textContent) return start();
  cls.toggle('clean');
  updateVideo();
};
document.onvisibilitychange = () => {
  if (document.hidden) return;
  keepAwake();
  if (stream?.getVideoTracks()[0].readyState === 'ended') start(); else updateVideo();
};

function fakeCamera() {                             // ?fake: a running clock, for tests without a camera
  const c = document.createElement('canvas');
  c.width = 1080; c.height = 1920;
  const g = c.getContext('2d');
  setInterval(() => {
    const t = performance.now();
    g.fillStyle = `hsl(${t / 50 % 360} 60% 30%)`; g.fillRect(0, 0, 1080, 1920);
    g.fillStyle = '#fff'; g.font = '700 260px system-ui'; g.fillText((t / 1000).toFixed(2), 120, 900);
    g.fillRect(t / 2 % 1080, 1200, 60, 200);
  }, 1000 / FPS);
  facing = 'environment';
  return c.captureStream(FPS);
}

if (!window.VideoEncoder) $('msg').textContent = 'This browser is too old: iOS 16.4 or newer is needed.';
else { setDelay(); start(); keepAwake(); }
if (location.protocol === 'https:') navigator.serviceWorker?.register('sw.js');
