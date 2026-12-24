// Webcam -> face landmarks, via Google's MediaPipe (runs in the browser).
import { extractFeatures } from './gaze.js';

const LIB = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.21';
const MODEL = 'https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task';

export async function createLandmarker(runningMode = 'VIDEO') {
  const { FaceLandmarker, FilesetResolver } = await import(`${LIB}/vision_bundle.mjs`);
  const files = await FilesetResolver.forVisionTasks(`${LIB}/wasm`);
  const make = (delegate) => FaceLandmarker.createFromOptions(files, {
    baseOptions: { modelAssetPath: MODEL, delegate },
    runningMode, numFaces: 1,
    outputFaceBlendshapes: true, outputFacialTransformationMatrixes: true,
  });
  return make('GPU').catch(() => make('CPU'));
}

export async function startCamera(video) {
  if (!navigator.mediaDevices?.getUserMedia) throw new Error('This browser cannot use a camera on this page.');
  video.srcObject = await navigator.mediaDevices.getUserMedia({
    video: { width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 60 }, facingMode: 'user' },
    audio: false,
  });
  await video.play();
}

/** Calls onFrame({ x, blink } | null, time) once per new camera frame. */
export function track(landmarker, video, onFrame) {
  let lastTime = 0;
  const detect = (image, width, height) => {
    const t = Math.max(performance.now(), lastTime + 0.01); // must always increase
    lastTime = t;
    onFrame(extractFeatures(landmarker.detectForVideo(image, t), width, height), t);
  };

  // Reading frames straight from the camera keeps working while other windows
  // cover this page. Animation frames stop, so they are only the fallback.
  const camera = video.srcObject?.getVideoTracks?.()[0];
  if (camera && 'MediaStreamTrackProcessor' in window) {
    const reader = new MediaStreamTrackProcessor({ track: camera, maxBufferSize: 1 }).readable.getReader();
    const canvas = new OffscreenCanvas(1, 1);
    const draw = canvas.getContext('2d', { alpha: false });
    (async () => {
      for (;;) {
        const { value: frame, done } = await reader.read();
        if (done) return onFrame(null, performance.now());
        const { displayWidth: w, displayHeight: h } = frame;
        if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
        draw.drawImage(frame, 0, 0);
        frame.close();
        detect(canvas, w, h);
      }
    })().catch((error) => { console.error(error); onFrame(null, performance.now()); });
    return;
  }

  let last = -1;
  const loop = () => {
    if (video.readyState >= 2 && video.currentTime !== last) {
      last = video.currentTime;
      detect(video, video.videoWidth, video.videoHeight);
    }
    requestAnimationFrame(loop);
  };
  loop();
}
