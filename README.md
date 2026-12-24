# Look and click

Control a Mac with your eyes and a click, using an ordinary webcam. Look somewhere and the pointer jumps there. Nudge the trackpad to fine-tune, then click.

This is an early prototype. Webcam tracking is good enough to reach the right area of the screen, not to hit small buttons by eye alone.

## Run it

You need a Mac with a webcam, Google Chrome, Python 3 and Apple's command line tools (`xcode-select --install`).

```bash
git clone https://github.com/seanfergyy/look-and-click.git
cd look-and-click
./start.command
```

The first run builds a small menu bar app called Gaze Mouse. Then, in Chrome:

1. Click **Turn on camera**.
2. Click **Calibrate** and follow the dots. It takes about 45 seconds.
3. Try the on-screen buttons, or click **Control my mouse** to move the real pointer.

To control the real pointer, allow Gaze Mouse in System Settings > Privacy & Security > Accessibility.

## Controls

| Action | How |
| --- | --- |
| Move the pointer | Look somewhere else on the screen |
| Fine-tune | Move the mouse or trackpad |
| Click | Click as usual, or tap right Option |
| Pause or resume | Hold right Option for 1 second, or use the eye icon in the menu bar |
| Recenter, recalibrate, show gaze dot | Press R, C or D on the page |

Keep the page's tab open while you use it. Eye control covers the display you calibrated on.

## Privacy

Video is processed in your browser and is never recorded or uploaded. The page downloads [MediaPipe](https://ai.google.dev/edge/mediapipe/solutions/vision/face_landmarker) and its face model from the internet when it loads.

## Tests

```bash
node --test gaze.test.mjs
"./Gaze Mouse.app/Contents/MacOS/GazeMouse" --self-test
```

To try the page without a camera, open `http://localhost:8123/?sim`. The mouse stands in for your eyes.

## License

[MIT](LICENSE)
