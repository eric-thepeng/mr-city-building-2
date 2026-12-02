import * as THREE from 'three';
import { AssetLibrary } from './assets.js';
import { Game } from './game.js';
import { XRInput, MouseInput } from './input.js';
import { EditorCamera } from './camera-controls.js';
import { Label, updateBillboards } from './ui.js';
import { batchJointPoses } from './xr-perf.js';
import { mergeExpansion } from './expansion.js';
import { randomSeed } from './mapgen.js';

const $ = (id) => document.getElementById(id);

// ?emulate  -> install Meta's Immersive Web Emulation Runtime (a Quest 3 in the
// browser) so XR can be tried without a headset; drive it from the console via window.__xrDevice.
async function installEmulator() {
  const { XRDevice, metaQuest3 } = await import('https://cdn.jsdelivr.net/npm/iwer@2.7.0/+esm');
  const device = new XRDevice(metaQuest3);
  device.installRuntime({ forceInstall: true });
  window.__xrDevice = device;
}

const params = new URLSearchParams(location.search);
// Snap Specs: see-through display, hands only, and fill rate is the main limit.
// Snap's docs say to turn antialiasing off there. ?specs forces this profile on.
const SPECS = params.has('specs') || /Spectacles|Snap ?OS/i.test(navigator.userAgent);
const HEADSET = SPECS || /OculusBrowser|Quest/i.test(navigator.userAgent);
// When the runtime has no 'local-floor', the 'local' origin is at the head.
// Assume this eye height so the world still sits on the floor.
const ASSUMED_EYE_HEIGHT = 1.55;
// Where the sandbox appears in XR, relative to the head when the session starts.
const BOARD_DISTANCE = 0.75; // centre of the board; its near edge is ~0.45 m away
const BOARD_BELOW_EYES = 0.45;

async function main() {
  if (params.has('emulate')) await installEmulator();
  batchJointPoses(); // hand joints without per-frame garbage (see xr-perf.js)
  const [data, expansion] = await Promise.all(['data/game-data.json', 'data/expansion.json'].map((u) => fetch(u).then((r) => r.json())));
  mergeExpansion(data, expansion); // buildings and nodes added after the Unity export
  const assets = new AssetLibrary(data);
  await assets.load((p) => { $('progress').style.width = `${Math.round(p * 100)}%`; });

  // ---------------------------------------------------------------- renderer
  const renderer = new THREE.WebGLRenderer({
    antialias: !SPECS && !params.has('noaa'),
    alpha: true,
    powerPreference: 'high-performance',
  });
  // Specs: the flat page is only a launcher, so keep its canvas at 1x
  renderer.setPixelRatio(SPECS ? 1 : Math.min(window.devicePixelRatio, 2));
  renderer.setSize(window.innerWidth, window.innerHeight);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.xr.enabled = true;
  // Specs: render the XR views at 60% resolution (less memory, less fill); ?fb=1 to override
  const fb = Number(params.get('fb')) || (SPECS ? 0.6 : 1);
  renderer.xr.setFramebufferScaleFactor(fb);
  if (SPECS) Label.resolution = 1;
  Label.renderer = renderer; // labels share one canvas and upload through the renderer
  renderer.xr.setReferenceSpaceType('local-floor');
  $('app').appendChild(renderer.domElement);

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(60, window.innerWidth / window.innerHeight, 0.01, 200);
  // desktop view: standing a step back from the sandbox
  camera.position.set(0, 1.2, 0.25);
  // The player rig. three.js applies the camera's parent transform to the XR pose.
  const rig = new THREE.Group();
  rig.name = 'Rig';
  rig.add(camera);
  scene.add(rig);

  // ---------------------------------------------------------------- lighting
  scene.add(new THREE.HemisphereLight(0xdfe9ff, 0x5a4636, 1.6));
  const sun = new THREE.DirectionalLight(0xfff1dc, 2.2);
  // Unity Directional Light rotation (0.408, -0.235, 0.109, 0.875), z mirrored
  const q = new THREE.Quaternion(-0.40821788, 0.23456968, 0.10938163, 0.8754261);
  sun.position.set(0, 0, 1).applyQuaternion(q).multiplyScalar(-10);
  scene.add(sun);

  // ---------------------------------------------------------------- sky
  // Only for VR / desktop. Specs is AR-only, so it gets neither sky nor fog: switching
  // fog off when AR starts would compile every shader a second time.
  const sky = SPECS ? null : makeSky(sun.position.clone().normalize());
  if (sky) scene.add(sky);
  const fog = SPECS ? null : new THREE.Fog(0xe0a078, 2.5, 6);
  scene.fog = fog;

  // ---------------------------------------------------------------- world
  // Every new game makes a new map (src/mapgen.js). ?seed=4821 starts on that one, and
  // ?map=classic plays the hand-made map (baked from the Unity landscape, see tools/bake.js).
  const seed = Number.parseInt(params.get('seed'), 10);
  const map = params.get('map') === 'classic' ? 'classic' : seed > 0 ? seed % 1e6 : randomSeed();
  const game = new Game({ data, assets, scene, map });
  // desktop: the sandbox sits on an imaginary table in front of the camera
  const DESK_BOARD = new THREE.Vector3(0, 0.72, -0.45);
  game.placeBoard(DESK_BOARD, 0);
  game.audio = makeAudio();
  game.events.addEventListener('money', (e) => { $('budget').textContent = e.amount; });
  game.events.addEventListener('hand', () => document.body.classList.remove('over'));
  game.events.addEventListener('over', () => document.body.classList.add('over'));
  game.events.addEventListener('score', (e) => { $('score').textContent = e.score; });
  // ?unlock: every building pack from the start (skips the milestones, for trying things out)
  game.progress.unlockAll = params.has('unlock');
  game.progress.reset();
  game.start();

  // ---------------------------------------------------------------- input
  // Unity Scene view style: right-drag looks around, WASD / arrows fly, wheel moves forward.
  // Behind the landing page the camera circles the board slowly; that stops once you play.
  const mouse = new MouseInput(camera, renderer.domElement, game);
  const controls = new EditorCamera(camera, renderer.domElement, {
    target: new THREE.Vector3(0, 0.8, -0.45),
    busy: () => !!mouse.dragging,
  });
  controls.autoRotate = true;
  mouse.cameraBusy = () => !!controls.mode;
  const xrInput = new XRInput(renderer, rig, game, { models: !SPECS });

  // In-world buttons under the budget sign (inside XR there is no HTML UI).
  let needsPlacement = false;
  const addButton = (text, x, onPress) => {
    const btn = new Label({ height: 0.018 * game.ui, bg: 'rgba(45,108,223,0.95)', billboard: false });
    btn.set(text);
    btn.mesh.position.set(x, -0.05 * game.ui, 0);
    btn.mesh.raycast = THREE.Mesh.prototype.raycast; // labels ignore rays by default
    game.money.anchor.add(btn.mesh);
    xrInput.addButton(btn, onPress);
  };
  addButton('New game', -0.1 * game.ui, () => game.newGame());
  addButton('Retry', 0, () => game.restart()); // the same map again
  addButton('Recenter', 0.092 * game.ui, () => { needsPlacement = true; });

  // ?fps: frame rate and frame time on a small sign above the budget (for on-device checks)
  const fpsLabel = params.has('fps') ? new Label({ height: 0.012 * game.ui, billboard: false }) : null;
  if (fpsLabel) {
    fpsLabel.mesh.position.set(0, 0.15 * game.ui, 0);
    game.money.anchor.add(fpsLabel.mesh);
  }
  let fpsFrames = 0;
  let fpsTime = 0;
  let fpsWorst = 0;

  // ---------------------------------------------------------------- XR session
  let mode = null;
  let xrFrames = 0;
  const startSession = async (sessionMode) => {
    // Only optional features: Spectacles documents immersive-ar + hands, but not
    // 'local-floor'. Requiring a feature the runtime lacks would fail the request.
    const session = await navigator.xr.requestSession(sessionMode, {
      optionalFeatures: ['local-floor', 'hand-tracking', 'bounded-floor'],
    });
    let floor = true;
    try {
      await session.requestReferenceSpace('local-floor');
    } catch {
      floor = false;
    }
    renderer.xr.setReferenceSpaceType(floor ? 'local-floor' : 'local');
    mode = sessionMode;
    syncLanding();
    const ar = sessionMode === 'immersive-ar';
    if (sky) sky.visible = !ar;
    scene.fog = ar ? null : fog;
    xrInput.setHandModelsVisible(!ar);
    mouse.enabled = false;
    session.addEventListener('end', () => {
      mode = null;
      syncLanding();
      rig.position.y = 0;
      game.placeBoard(DESK_BOARD, 0);
      if (sky) sky.visible = true;
      scene.fog = fog;
      mouse.enabled = true;
      document.body.classList.remove('in-xr');
    });
    // Without a floor space the origin is at the head, so lift the rig (camera,
    // hands and controllers) to put the player's eyes at a normal standing height.
    rig.position.y = floor ? 0 : ASSUMED_EYE_HEIGHT;
    await renderer.xr.setSession(session);
    // three.js resizes the page canvas to the full XR framebuffer while presenting,
    // although nothing is drawn to it then. Shrink its buffer so the frame memory isn't
    // held twice; three.js restores the size when the session ends.
    renderer.domElement.width = 1;
    renderer.domElement.height = 1;
    needsPlacement = true; // put the sandbox in front of the player once the head is tracked
    xrFrames = 0;
    window.__xrInfo = { mode: sessionMode, floor, blend: session.environmentBlendMode, enabled: session.enabledFeatures };
    document.body.classList.add('in-xr');
  };

  const setupButton = async (btn, sessionMode) => {
    const ok = !!navigator.xr && (await navigator.xr.isSessionSupported(sessionMode).catch(() => false));
    btn.hidden = !ok;
    btn.addEventListener('click', () => startSession(sessionMode).catch((err) => {
      console.error(err);
      alert(`Could not start ${sessionMode}: ${err.message}`);
    }));
    return ok;
  };
  const [hasAR, hasVR] = await Promise.all([setupButton($('enter-ar'), 'immersive-ar'), setupButton($('enter-vr'), 'immersive-vr')]);
  // The landing page offers only what this device can do, with one main button.
  const hasXR = hasAR || hasVR;
  $('enter-vr').classList.toggle('alt', hasAR);
  const playBtn = $('play-desktop');
  playBtn.hidden = HEADSET && hasXR;
  playBtn.classList.toggle('alt', hasXR);
  playBtn.textContent = hasXR ? 'Play with mouse' : 'Play';
  const note = $('xr-note');
  note.textContent = !window.isSecureContext ? 'AR and VR need HTTPS' : hasXR ? '' : 'AR and VR on Spectacles and Quest';
  note.classList.toggle('warn', !window.isSecureContext);
  if (SPECS) document.body.classList.add('specs');

  // landing page <-> desktop play
  let playing = false;
  // On the landing page, pull the picture back and up so the whole board sits above the title.
  const frameView = () => {
    const w = window.innerWidth;
    const h = window.innerHeight;
    camera.zoom = playing ? 1 : w < h ? 0.5 : 0.78;
    if (playing) camera.clearViewOffset();
    else camera.setViewOffset(w, h, 0, h * (w > 600 ? 0.15 : 0.16), w, h);
    camera.updateProjectionMatrix();
  };
  // The landing page shows the bare board; the signs come with play.
  function syncLanding() {
    Label.setHidden(!playing && !mode);
  }
  const setPlaying = (on) => {
    playing = on;
    syncLanding();
    document.body.classList.toggle('playing', on);
    controls.autoRotate = !on;
    if (!on) {
      // back on the landing page: return to the starting view before circling again
      camera.position.set(0, 1.2, 0.25);
      camera.lookAt(controls.target);
    }
    frameView();
  };
  frameView();
  syncLanding();
  $('play-desktop').addEventListener('click', () => setPlaying(true));
  $('back').addEventListener('click', () => setPlaying(false));
  $('restart').addEventListener('click', () => game.newGame());
  $('retry').addEventListener('click', () => game.restart());
  // the controls card can be hidden; remember that for this browser
  const setHelp = (hidden) => {
    document.body.classList.toggle('help-hidden', hidden);
    try { localStorage.setItem('help-hidden', hidden ? '1' : ''); } catch { /* storage may be blocked */ }
  };
  try { setHelp(localStorage.getItem('help-hidden') === '1'); } catch { /* ignore */ }
  $('hide-help').addEventListener('click', () => setHelp(true));
  $('show-help').addEventListener('click', () => setHelp(false));
  document.body.classList.add('loaded');
  window.__game = game; // handy for debugging in the console
  window.__xrInput = xrInput;
  window.__renderer = renderer;
  window.__camera = camera;

  window.addEventListener('resize', () => {
    camera.aspect = window.innerWidth / window.innerHeight;
    frameView();
    renderer.setSize(window.innerWidth, window.innerHeight);
  });

  // In XR the sandbox is placed relative to the head: ahead of the player and
  // below eye level, turned to face them. "Recenter" does it again.
  const head = new THREE.Vector3();
  const fwd = new THREE.Vector3();
  const placeInFront = () => {
    const cam = renderer.xr.getCamera();
    cam.getWorldPosition(head);
    cam.getWorldDirection(fwd);
    fwd.y = 0;
    if (fwd.lengthSq() < 1e-6) fwd.set(0, 0, -1);
    fwd.normalize();
    const pos = head.clone().addScaledVector(fwd, BOARD_DISTANCE);
    pos.y = head.y - BOARD_BELOW_EYES;
    game.placeBoard(pos, Math.atan2(-fwd.x, -fwd.z));
  };

  // ---------------------------------------------------------------- loop
  const clock = new THREE.Clock();
  const look = new THREE.Vector3();
  const panelPos = new THREE.Vector3();
  renderer.setAnimationLoop(() => {
    const rawDt = clock.getDelta();
    const dt = Math.min(rawDt, 0.1);
    if (fpsLabel) {
      fpsFrames++;
      fpsTime += rawDt;
      fpsWorst = Math.max(fpsWorst, rawDt);
      if (fpsTime >= 1) {
        fpsLabel.set(`${Math.round(fpsFrames / fpsTime)} fps · worst ${Math.round(fpsWorst * 1000)} ms`);
        fpsFrames = 0;
        fpsTime = 0;
        fpsWorst = 0;
      }
    }
    // Update the XR camera from this frame's head pose before the labels and the
    // budget sign turn towards it (otherwise they use last frame's pose and wobble).
    if (renderer.xr.isPresenting) renderer.xr.updateCamera(camera);
    if (!mode) {
      controls.update(dt);
      mouse.update();
    } else xrInput.update(dt);
    game.update(dt);
    const viewer = renderer.xr.isPresenting ? renderer.xr.getCamera() : camera;
    updateBillboards(scene, viewer);
    // keep the budget sign facing the player (yaw only)
    const panel = game.money.anchor;
    viewer.getWorldPosition(look);
    look.y = panel.getWorldPosition(panelPos).y;
    panel.lookAt(look);
    // the choice panel in the hand row faces the player fully (tilted back), so the
    // buildings standing on its cards stay above the text instead of in front of it
    const choice = game.progress.anchor;
    if (choice.visible) choice.lookAt(viewer.getWorldPosition(look));
    renderer.render(scene, camera);
    // the XR camera pose is valid after the first rendered frames
    if (mode && needsPlacement && ++xrFrames > 2) {
      placeInFront();
      needsPlacement = false;
    }
  });
}

/**
 * A Mars evening, drawn in one cheap shader (no textures): a peach horizon under a deep indigo
 * sky, a glow around the sun, two ranges of distant mesas and a dark plain below.
 */
function makeSky(sunDir) {
  const geo = new THREE.SphereGeometry(80, 32, 16);
  const mat = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    fog: false,
    uniforms: { sunDir: { value: sunDir } },
    vertexShader: 'varying vec3 vP; void main(){ vP = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }',
    fragmentShader: `precision mediump float;
      uniform vec3 sunDir; varying vec3 vP;
      const vec3 ZENITH = vec3(0.125, 0.145, 0.300);
      const vec3 MID = vec3(0.520, 0.350, 0.390);
      const vec3 HORIZON = vec3(0.930, 0.640, 0.450);
      const vec3 FAR_RIDGE = vec3(0.680, 0.420, 0.330);
      const vec3 NEAR_RIDGE = vec3(0.420, 0.245, 0.200);
      const vec3 PLAIN = vec3(0.285, 0.170, 0.140);
      float below(float y, float edge) { return 1.0 - smoothstep(edge - 0.0015, edge + 0.0015, y); }
      void main(){
        vec3 d = normalize(vP);
        float up = max(d.y, 0.0);
        vec3 c = mix(HORIZON, MID, smoothstep(0.0, 0.22, up));
        c = mix(c, ZENITH, smoothstep(0.12, 0.80, up));
        float s = max(dot(d, sunDir), 0.0);
        c += vec3(1.0, 0.72, 0.50) * (0.26 * pow(s, 12.0) + 0.50 * pow(s, 120.0));
        c = mix(c, vec3(1.0, 0.95, 0.86), smoothstep(0.9994, 0.9997, s));
        float a = atan(d.z, d.x);
        float far = 0.050 + 0.022 * sin(a * 3.0 + 1.0) + 0.012 * sin(a * 7.0 + 2.4) + 0.006 * sin(a * 17.0 + 0.6);
        float near = 0.022 + 0.014 * sin(a * 5.0 + 4.0) + 0.007 * sin(a * 11.0 + 1.7) + 0.003 * sin(a * 29.0);
        c = mix(c, FAR_RIDGE, below(d.y, far));
        c = mix(c, NEAR_RIDGE, below(d.y, near));
        if (d.y < 0.0) {
          // the plain, with soft dunes that fade out towards the horizon
          vec2 g = d.xz / max(-d.y, 0.06);
          float dune = sin(g.x * 2.1 + 1.6 * sin(g.y * 1.3)) * sin(g.y * 1.7 + 1.2 * sin(g.x * 0.9));
          c = mix(NEAR_RIDGE, PLAIN, smoothstep(0.0, 0.40, -d.y));
          c *= 1.0 + 0.14 * dune * smoothstep(0.03, 0.18, -d.y);
        }
        gl_FragColor = vec4(c, 1.0);
      }`,
  });
  const sky = new THREE.Mesh(geo, mat);
  sky.raycast = () => {};
  sky.name = 'Sky';
  return sky;
}

function makeAudio() {
  let ctx = null;
  const tones = {
    build: [[523, 0], [784, 0.08]],
    fail: [[220, 0], [180, 0.1]],
    coin: [[988, 0], [1319, 0.05]],
    milestone: [[659, 0], [784, 0.1], [1047, 0.2], [1319, 0.3]],
    cloud: [[1568, 0], [1175, 0.07], [880, 0.14]],
  };
  return {
    play(name) {
      try {
        ctx ??= new AudioContext();
        const now = ctx.currentTime;
        for (const [f, at] of tones[name] ?? []) {
          const o = ctx.createOscillator();
          const g = ctx.createGain();
          o.type = 'triangle';
          o.frequency.value = f;
          g.gain.setValueAtTime(0.0001, now + at);
          g.gain.exponentialRampToValueAtTime(0.12, now + at + 0.01);
          g.gain.exponentialRampToValueAtTime(0.0001, now + at + 0.15);
          o.connect(g).connect(ctx.destination);
          o.start(now + at);
          o.stop(now + at + 0.16);
        }
      } catch { /* audio is optional */ }
    },
  };
}

main().catch((err) => {
  console.error(err);
  $('xr-note').textContent = `Failed to load: ${err.message}`;
  $('xr-note').classList.add('warn');
});
