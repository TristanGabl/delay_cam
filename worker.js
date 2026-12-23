// Camera frames -> H.264 (hardware) -> ring buffer of the last 20 s -> decoder -> canvas.
// Each camera frame also drives the replay by one step, so there is no timer or animation loop.
const MAX_DELAY = 20000, GOP = 1000, BITRATE = 8e6;
const CODECS = ['avc1.640028', 'avc1.4d0028', 'avc1.42e028'];

let canvas, ctx, fps = 30, delay = 0, reader, track;
let gen = 0;                            // raised by a reset: older async results are ignored
let encoder, encKey, picking, lastKey, clock, errors = 0;
let chunks = [];                        // {t (ms), key, chunk, config}
let decoder, decConfig, next;           // next: index in chunks of the next one to decode
let skipUntil = 0, seekStart = 0;       // while seeking, frames before skipUntil are not drawn
let waiting = -1;

onmessage = ({ data: m }) => {
  if (m.canvas) { canvas = m.canvas; fps = m.fps; ctx = canvas.getContext('2d', { alpha: false }); }
  if (m.reset) reset();
  if ('delay' in m) { delay = m.delay; if (clock) play(performance.now()); }
  if (m.readable) read(m.readable);
  if (m.track) {
    if (self.MediaStreamTrackProcessor) {
      track = m.track;
      read(new MediaStreamTrackProcessor({ track }).readable);
    } else { m.track.stop(); postMessage({ needFrames: true }); }
  }
  if (m.frame) onFrame(m.frame);
};

function reset() {
  gen++;
  reader?.cancel().catch(() => {});
  track?.stop();
  reader = track = null;
  closeEncoder(); closeDecoder();
  chunks = [];
  clock = null;
  errors = 0;
}

async function read(readable) {
  const r = reader = readable.getReader();
  try {
    for (;;) {
      const { value, done } = await r.read();
      if (done) return;
      if (r === reader) onFrame(value); else value.close();
    }
  } catch {}
}

function onFrame(frame) {
  // Camera timestamps are even, arrival times are not: use the first, tied to our clock.
  const now = performance.now(), ts = frame.timestamp / 1000;
  if (!clock || Math.abs(ts + clock.offset - now) > 100) clock = { offset: now - ts };
  const t = ts + clock.offset;
  encode(frame, t);
  frame.close();
  play(t);
}

// --- encoder ---

function encode(frame, t) {
  const { width, height } = frame.visibleRect;
  const w = width & ~1, h = height & ~1, rotation = frame.rotation || 0, flip = !!frame.flip;
  const key = [w, h, rotation, flip].join();
  if (key !== encKey || encoder?.state !== 'configured') {   // first frame, turned phone, or an error
    if (picking !== key) openEncoder(key, w, h, { rotation, flip });
    return;
  }
  if (encoder.encodeQueueSize > 2) return;
  const keyFrame = t - lastKey >= GOP || t < lastKey;
  if (keyFrame) lastKey = t;
  const f = new VideoFrame(frame, { timestamp: Math.round(t * 1000) });
  try { encoder.encode(f, { keyFrame }); } catch (e) { fail(e); }
  f.close();
}

async function openEncoder(key, width, height, orientation) {
  const g = gen;
  picking = key;
  let config;
  search: for (const hardwareAcceleration of ['prefer-hardware', 'no-preference'])
    for (const codec of CODECS) {
      const c = { codec, width, height, bitrate: BITRATE, framerate: fps, latencyMode: 'realtime', hardwareAcceleration };
      if ((await VideoEncoder.isConfigSupported(c).catch(() => null))?.supported) { config = c; break search; }
    }
  if (g !== gen || picking !== key) return;
  if (!config) return postMessage({ error: 'This device has no H.264 encoder for the camera picture.' });
  closeEncoder();
  let decoderConfig;
  const mine = encoder = new VideoEncoder({
    output(chunk, meta) {
      if (g !== gen) return;
      if (meta?.decoderConfig) decoderConfig = { ...orientation, ...meta.decoderConfig, optimizeForLatency: true };
      errors = 0;
      store({ t: chunk.timestamp / 1000, key: chunk.type === 'key', chunk, config: decoderConfig });
    },
    error(e) { if (mine === encoder) fail(e); },
  });
  encoder.configure(config);
  encKey = key;
  lastKey = -Infinity;
}

function closeEncoder() {
  if (encoder && encoder.state !== 'closed') encoder.close();
  encoder = encKey = picking = null;
}

// iOS may take the codecs away in the background: open them again, give up only if that never helps.
function fail(e) {
  closeEncoder(); closeDecoder();
  if (++errors > 5) postMessage({ error: `Video codec failed: ${e.message}. Tap to restart.` });
}

function store(rec) {
  chunks.push(rec);
  if (!rec.key) return;
  // Drop whole groups that even the longest delay no longer needs.
  const oldest = rec.t - MAX_DELAY - 200;
  let cut = 0;
  for (let i = 1; i < chunks.length && chunks[i].t <= oldest; i++) if (chunks[i].key) cut = i;
  if (cut) {
    chunks.splice(0, cut);
    if (next !== undefined) { next -= cut; if (next < 0) next = undefined; }
  }
}

// --- replay ---

function play(now) {
  if (!delay) { closeDecoder(); return wait(0); }
  const target = now - delay + 500 / fps;           // half a frame, so rounding never flips a frame
  if (!chunks.length || target < chunks[0].t) {
    closeDecoder();
    return wait(Math.ceil((chunks.length ? chunks[0].t - target : delay) / 1000));
  }
  let i = chunks.length - 1;
  while (chunks[i].t > target) i--;

  if (seekStart && performance.now() - seekStart > 500) seekStart = 0;
  const back = next === undefined || i < next - 3;
  if (back && seekStart && next !== undefined) return;   // slider still moving: finish this seek first
  if (back || i > next + 3) {
    let k = i;
    while (!chunks[k].key) k--;
    if (back) { closeDecoder(); next = k; } else if (k > next) next = k;
    skipUntil = chunks[i].chunk.timestamp;
    seekStart = performance.now();
  }
  try {
    for (; next <= i; next++) {
      const { chunk, config, key } = chunks[next];
      if (!decoder || (key && config !== decConfig)) openDecoder(config);
      decoder.decode(chunk);
    }
  } catch (e) { fail(e); }
}

function openDecoder(config) {
  if (!decoder) {
    const mine = decoder = new VideoDecoder({
      output(frame) {
        if (mine === decoder && frame.timestamp >= skipUntil) draw(frame);
        frame.close();
      },
      error(e) { if (mine === decoder) fail(e); },
    });
  }
  decoder.configure(decConfig = config);
}

function closeDecoder() {
  if (decoder && decoder.state !== 'closed') decoder.close();
  decoder = decConfig = null;
  next = undefined;
  skipUntil = seekStart = 0;
}

function draw(frame) {
  const w = frame.displayWidth, h = frame.displayHeight;
  if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
  ctx.drawImage(frame, 0, 0, w, h);
  seekStart = 0;
  wait(0);
}

function wait(s) {
  if (s !== waiting) postMessage({ wait: waiting = s });
}
