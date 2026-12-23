# Delay Cam

**https://tristangabl.github.io/delay_cam/**

Web app for the iPhone: shows the camera picture 0 to 20 s late, so you can watch yourself right after a move.

- Slider: the delay. Corner: the live picture. A tap hides or shows both.
- Two fingers zoom, one finger moves the zoomed picture.
- Video only, no microphone, so music from other apps keeps playing.
- Nothing is saved or uploaded: the last 20 s stay in memory (about 20 MB).

Needs iOS 16.4 or newer and HTTPS (Safari gives the camera only to secure pages).

## Run

    python3 -m http.server 8765

Open `http://localhost:8765`, or `http://localhost:8765/?fake` for a running clock instead of the camera.
There is no build step.

## How it works

`worker.js` encodes each camera frame to H.264, keeps the last 20 s, and decodes the frame that is due.
Safari loses the rotation of camera frames when it encodes them, so the worker finds it by comparing a decoded frame with the live picture (`findRot`).
`?fake=90`, `180` or `270` simulates this.
