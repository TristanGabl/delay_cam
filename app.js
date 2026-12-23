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
  if ('rot' in data) { localStorage[turnKey()] = data.rot; if (data.sure) stopMatching(); }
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
    feed((fakeRaw || stream).getVideoTracks()[0]);
    turned();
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

// Safari turns the live video upright but drops the turn when it encodes, and does not say which
// one it was. So the worker compares a decoded frame with a small copy of the live picture, at the
// start and after each turn of the phone, until it is sure. Known answers are the first guess.
const N = 32;
const small = Object.assign(document.createElement('canvas'), { width: N, height: N }).getContext('2d', { willReadFrequently: true });
small.imageSmoothingQuality = 'high';
const turnKey = () => `rot-${facing}-${screen.orientation?.angle ?? 0}`;
// iPhone turned to the left: the angle is known (front camera seen on an iPhone, back camera is the sensor's own position).
const known = () => window.orientation === 90 ? (facing === 'user' ? 180 : 0) : null;
let matching = 0;
function turned() {
  const fixed = known();
  worker.postMessage({ turned: true, guess: fixed ?? localStorage[turnKey()] });
  stopMatching();
  if (fixed !== null) return;
  matching = setInterval(match, 300);
  updateVideo();
}
function match() {
  if (document.hidden || video.readyState < 2 || !video.videoWidth) return;
  small.drawImage(video, 0, 0, N, N);
  worker.postMessage({ upright: small.getImageData(0, 0, N, N).data, wide: Math.sign(video.videoWidth - video.videoHeight) });
}
function stopMatching() { clearInterval(matching); matching = 0; updateVideo(); }
video.onresize = turned;
screen.orientation?.addEventListener('change', turned);

// The live video only runs while it is visible, feeds the worker, or is the reference above.
function updateVideo() {
  const needed = cls.contains('live') || !cls.contains('clean') || matching || feedFromVideo.id === feedId;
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

// Two fingers zoom, one finger moves the zoomed picture. Only the screen zooms, so it is instant at any delay.
const stage = $('stage'), fingers = new Map();
let zoom = 1, panX = 0, panY = 0, gesture = false, downAt;
function zoomTo(z, x, y) {
  const mx = (z - 1) * innerWidth / 2, my = (z - 1) * innerHeight / 2;
  zoom = z; panX = Math.max(-mx, Math.min(mx, x)); panY = Math.max(-my, Math.min(my, y));
  stage.style.setProperty('--z', z);
  stage.style.setProperty('--x', panX + 'px');
  stage.style.setProperty('--y', panY + 'px');
}
function grip() {                                   // middle of the fingers (from the screen centre), and their distance
  const [a, b = a] = [...fingers.values()];
  return { x: (a.x + b.x - innerWidth) / 2, y: (a.y + b.y - innerHeight) / 2, d: Math.hypot(a.x - b.x, a.y - b.y) };
}
stage.onpointerdown = e => {
  if (!fingers.size) { gesture = false; downAt = e; }
  if (fingers.size < 2) fingers.set(e.pointerId, { x: e.clientX, y: e.clientY });
  if (fingers.size > 1) gesture = true;
};
stage.onpointermove = e => {
  if (!fingers.has(e.pointerId)) return;
  if (Math.hypot(e.clientX - downAt.clientX, e.clientY - downAt.clientY) > 10) gesture = true;
  const a = grip();
  fingers.set(e.pointerId, { x: e.clientX, y: e.clientY });
  const b = grip(), z = Math.max(1, Math.min(8, a.d ? zoom * b.d / a.d : zoom)), k = z / zoom;
  zoomTo(z, b.x + (panX - a.x) * k, b.y + (panY - a.y) * k);
};
stage.onpointerup = stage.onpointercancel = e => fingers.delete(e.pointerId);
window.addEventListener('resize', () => zoomTo(zoom, panX, panY));

let lock;
async function keepAwake() {
  if (document.hidden || (lock && !lock.released)) return;
  try { lock = await navigator.wakeLock?.request('screen'); } catch {}
}

slider.value = localStorage.delay ?? 5;
slider.oninput = setDelay;
$('bar').onclick = e => e.stopPropagation();
$('flip').onclick = () => { zoomTo(1, 0, 0); facing = localStorage.facing = facing === 'user' ? 'environment' : 'user'; start(); };
document.onclick = () => {
  keepAwake();
  if ($('msg').textContent) return start();
  if (gesture) return;
  cls.toggle('clean');
  updateVideo();
};
document.onvisibilitychange = () => {
  if (document.hidden) return;
  keepAwake();
  if (stream?.getVideoTracks()[0].readyState === 'ended') start(); else updateVideo();
};

// ?fake: a running clock, for tests without a camera. ?fake=180: the worker gets it turned, as on the iPhone.
let fakeRaw, fakeTurn = +new URLSearchParams(location.search).get('fake');
function fakeCamera() {
  const raw = document.createElement('canvas'), r = raw.getContext('2d');
  [raw.width, raw.height] = fakeTurn % 180 ? [1920, 1080] : [1080, 1920];
  const c = document.createElement('canvas');
  c.width = 1080; c.height = 1920;
  const g = c.getContext('2d');
  setInterval(() => {
    const t = performance.now();
    g.fillStyle = `hsl(${t / 50 % 360} 60% 30%)`; g.fillRect(0, 0, 1080, 1920);
    g.fillStyle = '#fff'; g.font = '700 260px system-ui'; g.fillText((t / 1000).toFixed(2), 120, 900);
    g.fillRect(t / 2 % 1080, 1200, 60, 200);
    r.setTransform(1, 0, 0, 1, raw.width / 2, raw.height / 2);
    r.rotate(-fakeTurn * Math.PI / 180);
    r.drawImage(c, -540, -960);
  }, 1000 / FPS);
  facing = 'environment';
  fakeRaw = raw.captureStream(FPS);
  return c.captureStream(FPS);
}

if (!window.VideoEncoder) $('msg').textContent = 'This browser is too old: iOS 16.4 or newer is needed.';
else { setDelay(); start(); keepAwake(); }
if (location.protocol === 'https:') navigator.serviceWorker?.register('sw.js');
