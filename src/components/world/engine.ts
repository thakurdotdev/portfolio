import {
  BufferAttribute,
  BufferGeometry,
  ClampToEdgeWrapping,
  DataTexture,
  FloatType,
  HalfFloatType,
  Mesh,
  NearestFilter,
  PlaneGeometry,
  PerspectiveCamera,
  Points,
  RGBAFormat,
  Scene,
  ShaderMaterial,
  WebGLRenderer,
} from "three";
import { GPUComputationRenderer } from "three/examples/jsm/misc/GPUComputationRenderer.js";
import { getClockTime } from "@/lib/clock-time";
import { onScenes, stageRect, type Rect, type SceneInfo, type SceneState } from "@/lib/scenes";
import { rotX, rotY, scripts, stepAt, type SceneLabel, type SceneScript } from "@/lib/scene-steps";
import { addTick } from "@/lib/ticker";
import { layoutBoot, type BootLayout } from "./boot-text";
import { loadPortrait, samplePortrait } from "./portrait";
import { BOOT_POSITION, BOOT_VELOCITY, FRAG, POSITION, VELOCITY, VERT } from "./shaders";

const KINDS: Record<string, number> = {
  scatter: 0,
  portrait: 1,
  tunnel: 2,
  supervisor: 3,
  room: 4,
  pipeline: 5,
  workflow: 6,
  clock: 7,
  boot: 13,
  outbox: 9,
  encrypt: 10,
  screen: 11,
  chat: 12,
};

const FOV = 40;
const CAM_Z = 8;
const SIZE = 2.6;
/* Share of dots that drift free of the scenes, as faint dust. */
const DUST = 0.02;

/* A seeded random, so the dots sit in the same places on every visit. */
function rng(seed: number) {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const damp = (from: number, to: number, rate: number, dt: number) => from + (to - from) * (1 - Math.exp(-rate * dt));
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

function dataTexture(data: Float32Array, S: number) {
  const t = new DataTexture(data, S, S, RGBAFormat, FloatType);
  t.minFilter = t.magFilter = NearestFilter;
  t.needsUpdate = true;
  return t;
}

/* A 5×7 dot-matrix font, one string of 35 bits per digit. */
const GLYPHS = [
  "01110100011001110101110011000101110",
  "00100011000010000100001000010001110",
  "01110100010000100010001000100011111",
  "11110000010000101110000010000111110",
  "00010001100101010010111110001000010",
  "11111100001111000001000011000101110",
  "00110010001000011110100011000101110",
  "11111000010001000100010000100001000",
  "01110100011000101110100011000101110",
  "01110100011000101111000010001001100",
];

/*
 * Lays out "HHMM" as LEDs: lit ones get most of the dots, unlit ones a few, so the whole
 * display reads as a panel. Unit space: the stage is 2 tall. Returns the display width.
 */
function layoutClock(hhmm: string, out: Float32Array, slots: Int32Array) {
  const n = slots.length;
  const pitch = 0.225;
  const leds: { x: number; y: number; w: number }[] = [];
  // Columns: digit, gap, digit, gap, colon, gap, digit, gap, digit.
  const plan = [0, -1, 1, -1, "c", -1, 2, -1, 3] as const;
  let col = 0;
  for (const item of plan) {
    if (item === -1) {
      col += 1;
      continue;
    }
    if (item === "c") {
      for (let r = 0; r < 7; r++) leds.push({ x: col, y: r, w: r === 2 || r === 4 ? 2 : 0.13 });
      col += 1;
      continue;
    }
    const g = GLYPHS[Number(hhmm[item])];
    for (let r = 0; r < 7; r++) for (let c = 0; c < 5; c++) leds.push({ x: col + c, y: r, w: g[r * 5 + c] === "1" ? 1 : 0.13 });
    col += 5;
  }
  const cols = col;
  const lit = leds.filter((l) => l.w >= 1);
  const unlit = leds.filter((l) => l.w < 1);
  const litShare = Math.floor(n * 0.74);
  let i = 0;
  const place = (group: typeof leds, count: number, radius: number) => {
    group.forEach((l, gi) => {
      const m = Math.floor(count / group.length) + (gi < count % group.length ? 1 : 0);
      for (let k = 0; k < m && i < n; k++, i++) {
        const rr = Math.sqrt((k + 0.5) / m) * radius;
        const an = k * 2.39996323;
        const o = slots[i] * 4;
        out[o] = (l.x - (cols - 1) / 2) * pitch + Math.cos(an) * rr;
        out[o + 1] = (3 - l.y) * pitch + 0.14 + Math.sin(an) * rr;
        out[o + 2] = l.w >= 1 ? 0.05 : 0;
        out[o + 3] = l.w;
      }
    });
  };
  place(lit, litShare, pitch * 0.36);
  place(unlit, n - litShare, pitch * 0.26);
  return cols * pitch;
}

export function startWorld(canvas: HTMLCanvasElement, opts: { portrait: string; onReady?: () => void }) {
  const root = document.documentElement;
  const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const coarse = matchMedia("(pointer: coarse)").matches;
  const small = Math.min(window.innerWidth, window.innerHeight) < 700;
  // Every dot is one texel of an S×S texture.
  const S = coarse || small ? 90 : 128;
  const N = S * S;

  const fail = () => {
    root.dataset.webgl = "off";
    if (root.dataset.intro === "play") root.dataset.intro = "done";
    return () => {};
  };

  let renderer: WebGLRenderer;
  try {
    renderer = new WebGLRenderer({ canvas, antialias: false, alpha: true, powerPreference: "high-performance" });
  } catch {
    return fail();
  }
  const floatRT = renderer.extensions.has("EXT_color_buffer_float");
  if (!floatRT && !renderer.extensions.has("EXT_color_buffer_half_float")) {
    renderer.dispose();
    return fail();
  }
  renderer.setClearColor(0x000000, 0);
  let dpr = Math.min(window.devicePixelRatio || 1, coarse ? 2 : 1.75);
  renderer.setPixelRatio(dpr);

  const camera = new PerspectiveCamera(FOV, 1, 0.1, 100);
  camera.position.set(0, 0, CAM_Z);
  const scene = new Scene();

  // Per-dot constants.
  const rand = rng(7);
  const seed = new Float32Array(N * 4);
  const extra = new Float32Array(N * 4);
  for (let i = 0; i < N * 4; i++) seed[i] = rand();
  for (let i = 0; i < N * 4; i++) extra[i] = rand();
  const portraitData = new Float32Array(N * 4);
  for (let i = 0; i < N; i++) portraitData[i * 4 + 3] = -1;
  const tSeed = dataTexture(seed, S);
  const tExtra = dataTexture(extra, S);
  // Dots that take part in scenes. The rest (extra.x < DUST) only drift, so the scenes with
  // one dot per cell (the portrait, the clock) are laid out on these alone.
  const slots = Int32Array.from({ length: N }, (_, i) => i).filter((i) => extra[i * 4] >= DUST);
  const tPortrait = dataTexture(portraitData, S);
  const clockData = new Float32Array(N * 4);
  const tClock = dataTexture(clockData, S);
  const textData = new Float32Array(N * 4);
  const tText = dataTexture(textData, S);
  // Per dot, for the last switch: where it left from (stage space) and which seed it plays,
  // plus how far it has to go. Until the first match every dot plays its own seed.
  const flyData = new Float32Array(N * 4);
  for (let i = 0; i < N; i++) flyData[i * 4 + 3] = i;
  const tFly = dataTexture(flyData, S);

  // World units per CSS pixel on the z = 0 plane.
  let vw = 0;
  let vh = 0;
  let wpp = 1;
  const viewH = 2 * CAM_Z * Math.tan(((FOV / 2) * Math.PI) / 180);
  const resize = () => {
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    if (w === vw && Math.abs(h - vh) < 2) return;
    vw = w;
    vh = h;
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    wpp = viewH / h;
  };
  resize();

  // The canvas is fixed to the viewport, so a DOM rect maps straight onto it.
  const toStage = (r: Rect, fill: boolean): [number, number, number] => [
    (r.x + r.w / 2 - vw / 2) * wpp,
    -(r.y + r.h / 2 - vh / 2) * wpp,
    (fill ? vh : Math.min(r.w, r.h)) * 0.5 * wpp,
  ];
  const stageOf = (s: SceneInfo) => toStage(stageRect(s), s.stage === "viewport");

  // The simulation: positions (xyz, opacity) and velocities (xyz, size).
  const gpu = new GPUComputationRenderer(S, S, renderer);
  if (!floatRT) gpu.setDataType(HalfFloatType);
  const posVar = gpu.addVariable("tPos", POSITION, gpu.createTexture());
  const velVar = gpu.addVariable("tVel", VELOCITY, gpu.createTexture());
  gpu.setVariableDependencies(posVar, [posVar, velVar]);
  gpu.setVariableDependencies(velVar, [posVar, velVar]);

  // Shared uniform objects: setting `.value` once updates both passes.
  const shared = {
    uTime: { value: 0 },
    uN: { value: N },
    uSec: { value: 0 },
    uClockW: { value: 5.6 },
    uGrid: { value: 100 },
    uWpp: { value: wpp },
    uSize: { value: SIZE },
    uRot: { value: [0, 0] },
    uKindB: { value: 1 },
    uStageB: { value: [0, 0, 1] },
    uAlphaB: { value: 1 },
    uSwitch: { value: -10 },
    tFly: { value: tFly },
    uFlyOn: { value: 0 },
    uStory: { value: 0 },
    uLoop: { value: 0 },
    uStepW: { value: [1, 1, 1, 1] },
    uDt: { value: 1 / 60 },
    uSnap: { value: reduce ? 1 : 0 },
    tSeed: { value: tSeed },
    tExtra: { value: tExtra },
    tPortrait: { value: tPortrait },
    tClock: { value: tClock },
    tText: { value: tText },
    uTyped: { value: 0 },
    uChars: { value: 1 },
    uCursor: { value: [0, 0] },
  };
  const velU = {
    uPointer: { value: [0, 0, 0] },
    uPointerVel: { value: [0, 0] },
    uShock: { value: [0, 0, -10, 0] },
    uProbe: { value: 0 },
    uKindP: { value: 0 },
    uStageP: { value: [0, 0, 1] },
    uAlphaP: { value: 1 },
  };
  const posU = { uShiftB: { value: [0, 0, 0] } };
  Object.assign(velVar.material.uniforms, shared, velU);
  Object.assign(posVar.material.uniforms, shared, posU);
  if (gpu.init() !== null) {
    renderer.dispose();
    return fail();
  }

  // The full passes compile in the background (KHR_parallel_shader_compile), so the page never
  // freezes on them. Until they are ready the boot runs on a cut that only knows its own shape.
  // Compiled against a simulation target, so the first real pass reuses the program as is.
  // Without the extension compiling blocks the GPU, so a boot starts it only once the command
  // is typed: the wait falls on the hold, with the command on screen.
  const fullPos = posVar.material;
  const fullVel = velVar.material;
  const bootPass = (src: string, full: ShaderMaterial) =>
    gpu.createShaderMaterial("\nuniform sampler2D tPos;\nuniform sampler2D tVel;\n" + src, { ...full.uniforms });
  const bootPos = bootPass(BOOT_POSITION, fullPos);
  const bootVel = bootPass(BOOT_VELOCITY, fullVel);
  let compiled = false;
  let compiling: Promise<void> | null = null;
  // Like the simulation's own quad, no normals: they would make it a different program.
  const warmQuad = new PlaneGeometry(2, 2).deleteAttribute("normal");
  const compileFull = () => {
    if (compiling) return compiling;
    const warm = new Scene().add(new Mesh(warmQuad, fullPos), new Mesh(warmQuad, fullVel));
    renderer.setRenderTarget(posVar.renderTargets[0]);
    compiling = renderer.compileAsync(warm, camera).then(() => {
      compiled = true;
      warmQuad.dispose();
    });
    renderer.setRenderTarget(null);
    return compiling;
  };
  if (renderer.extensions.has("KHR_parallel_shader_compile") || root.dataset.intro !== "play" || reduce) {
    compileFull();
  }

  /*
   * Matching, at each switch: every dot is given the target nearest to where it is, so dots
   * travel short distances instead of crossing the stage. One pass writes where every seed's
   * target is in the new scene (the velocity pass in probe mode, so no other program), both
   * that and the current positions are read back without stalling, and the CPU pairs them
   * up by sorting: into vertical strips by x, then by y inside each strip, rank to rank.
   * Visible dots are paired with visible targets first, so hidden ones never fly in from
   * one point. It costs a sort of the dots once per switch and nothing per frame.
   */
  const probeRT = floatRT
    ? gpu.createRenderTarget(S, S, ClampToEdgeWrapping, ClampToEdgeWrapping, NearestFilter, NearestFilter)
    : null;
  const readPos = new Float32Array(N * 4);
  const readTarget = new Float32Array(N * 4);
  const keys = new Float64Array(N);
  const ord = new Int32Array(N);
  const SHIFT = 32768;

  /* Sorts `idx` (indices into `pos`) in place by one coordinate. */
  const sortBy = (idx: Int32Array, pos: Float32Array, axis: number, lo: number, hi: number) => {
    const n = idx.length;
    if (n < 2) return;
    const k = keys.subarray(0, n);
    const span = hi - lo || 1;
    for (let j = 0; j < n; j++) {
      const q = Math.floor(clamp((pos[idx[j] * 4 + axis] - lo) / span, 0, 1) * 1048575);
      k[j] = q * SHIFT + j;
    }
    k.sort();
    const tmp = ord.subarray(0, n);
    for (let j = 0; j < n; j++) tmp[j] = idx[k[j] % SHIFT];
    idx.set(tmp);
  };

  /* Pairs a[i] with b[i] for two equal-sized sets: strips by x, then by y. */
  const pairUp = (a: Int32Array, b: Int32Array, box: number[], out: (dot: number, seed: number) => void) => {
    const n = a.length;
    const strips = Math.max(1, Math.round(Math.sqrt(n / 5)));
    sortBy(a, readPos, 0, box[0], box[1]);
    sortBy(b, readTarget, 0, box[0], box[1]);
    for (let s = 0; s < strips; s++) {
      const from = Math.floor((s * n) / strips);
      const to = Math.floor(((s + 1) * n) / strips);
      const sa = a.subarray(from, to);
      const sb = b.subarray(from, to);
      sortBy(sa, readPos, 1, box[2], box[3]);
      sortBy(sb, readTarget, 1, box[2], box[3]);
      for (let j = 0; j < sa.length; j++) out(sa[j], sb[j]);
    }
  };

  /* Every `step`-th of `from`, `count` in all, and the rest. */
  const pick = (from: Int32Array, count: number): [Int32Array, Int32Array] => {
    const chosen = new Int32Array(count);
    const rest = new Int32Array(from.length - count);
    let c = 0;
    let r = 0;
    for (let j = 0; j < from.length; j++) {
      if (c < count && Math.floor(((c + 0.5) * from.length) / count) === j) chosen[c++] = from[j];
      else rest[r++] = from[j];
    }
    return [chosen, rest.subarray(0, r)];
  };

  const match = (stage: [number, number, number]) => {
    const visible = (buf: Float32Array) => slots.filter((i) => buf[i * 4 + 3] > 0.04);
    const hidden = (buf: Float32Array) => slots.filter((i) => !(buf[i * 4 + 3] > 0.04));
    const aVis = visible(readPos);
    const aHid = hidden(readPos);
    const bVis = visible(readTarget);
    const bHid = hidden(readTarget);
    let lo = Infinity;
    let hi = -Infinity;
    let bot = Infinity;
    let top = -Infinity;
    for (const i of slots) {
      for (const buf of [readPos, readTarget]) {
        const x = buf[i * 4];
        const y = buf[i * 4 + 1];
        if (x < lo) lo = x;
        if (x > hi) hi = x;
        if (y < bot) bot = y;
        if (y > top) top = y;
      }
    }
    const box = [lo, hi, bot, top];
    const reach = Math.max(stage[2], 0.4) * 2.5;
    // fly: from where it is. appear: a hidden dot that becomes visible shows up in place.
    const assign = (fly: boolean) => (dot: number, seed: number) => {
      const o = dot * 4;
      const t = seed * 4;
      const [src, at] = fly ? [readPos, o] : [readTarget, t];
      flyData[o] = src[at] - stage[0];
      flyData[o + 1] = src[at + 1] - stage[1];
      flyData[o + 2] = src[at + 2];
      const dn = fly ? clamp(Math.hypot(readTarget[t] - readPos[o], readTarget[t + 1] - readPos[o + 1]) / reach, 0, 1) : 0;
      flyData[o + 3] = seed + dn * 0.9;
    };
    if (aVis.length >= bVis.length) {
      const [moving, spare] = pick(aVis, bVis.length);
      pairUp(moving, bVis, box, assign(true));
      const rest = new Int32Array(spare.length + aHid.length);
      rest.set(spare);
      rest.set(aHid, spare.length);
      pairUp(rest, bHid, box, assign(true));
    } else {
      const [reached, extra] = pick(bVis, aVis.length);
      pairUp(aVis, reached, box, assign(true));
      const rest = new Int32Array(extra.length + bHid.length);
      rest.set(extra);
      rest.set(bHid, extra.length);
      pairUp(aHid, rest, box, assign(false));
    }
    tFly.needsUpdate = true;
  };

  // What is drawn: one point per texel.
  const refs = new Float32Array(N * 2);
  for (let i = 0; i < N; i++) {
    refs[i * 2] = ((i % S) + 0.5) / S;
    refs[i * 2 + 1] = (Math.floor(i / S) + 0.5) / S;
  }
  const geo = new BufferGeometry();
  geo.setAttribute("position", new BufferAttribute(new Float32Array(N * 3), 3));
  geo.setAttribute("aRef", new BufferAttribute(refs, 2));
  const drawU = {
    tPos: { value: null as unknown },
    tVel: { value: null as unknown },
    tSeed: { value: tSeed },
    tExtra: { value: tExtra },
    uTime: shared.uTime,
    uView: { value: [1, 1] },
    uCamZ: { value: CAM_Z },
    uScroll: { value: 0 },
    uDpr: { value: dpr },
    uDust: { value: DUST },
    uSize: shared.uSize,
    uInk: { value: [1, 1] },
    uFlow: { value: [1, 1, 1] },
  };
  const material = new ShaderMaterial({
    vertexShader: VERT,
    fragmentShader: FRAG,
    uniforms: drawU,
    transparent: true,
    depthTest: false,
    depthWrite: false,
    premultipliedAlpha: true,
  });
  const points = new Points(geo, material);
  points.frustumCulled = false;
  scene.add(points);

  // Every dot starts in one point and bursts out of it.
  const burst = (center: [number, number, number]) => {
    const pos = new Float32Array(N * 4);
    const vel = new Float32Array(N * 4);
    const r = rng(11);
    for (let i = 0; i < N; i++) {
      const u = r() * 2 - 1;
      const a = r() * Math.PI * 2;
      const q = Math.sqrt(1 - u * u);
      const dir = [q * Math.cos(a), u, q * Math.sin(a)];
      const speed = center[2] * (1.5 + Math.pow(r(), 2) * 9);
      pos[i * 4] = center[0] + dir[0] * 0.01;
      pos[i * 4 + 1] = center[1] + dir[1] * 0.01;
      pos[i * 4 + 2] = dir[2] * 0.01;
      vel[i * 4] = dir[0] * speed;
      vel[i * 4 + 1] = dir[1] * speed;
      vel[i * 4 + 2] = dir[2] * speed;
      vel[i * 4 + 3] = 1.2;
    }
    const tp = dataTexture(pos, S);
    const tv = dataTexture(vel, S);
    for (const rt of posVar.renderTargets) gpu.renderTexture(tp, rt);
    for (const rt of velVar.renderTargets) gpu.renderTexture(tv, rt);
    tp.dispose();
    tv.dispose();
  };

  // The photo. Resampled when the theme flips, and the dots flow to the new halftone.
  let photo: ImageData | null = null;
  const fillPortrait = () => {
    if (!photo) return;
    shared.uGrid.value = samplePortrait(photo, portraitData, slots, !root.classList.contains("dark"));
    tPortrait.needsUpdate = true;
  };

  /*
   * The theme: dots draw a little stronger on the light theme, where they read fainter, and
   * the accent (--flow) is converted for the canvas. The canvas is difference-blended, so to
   * show colour C over background B it draws |B - C|: B - C on light, B + C on dark.
   */
  const hex = (v: string) => {
    const m = v.trim().match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i);
    if (!m) return null;
    const h = m[1].length === 3 ? [...m[1]].map((c) => c + c).join("") : m[1];
    return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16) / 255);
  };
  const applyTheme = () => {
    const light = !root.classList.contains("dark");
    drawU.uInk.value = light ? [1.4, 1.12] : [1, 1];
    const css = getComputedStyle(root);
    const bg = hex(css.getPropertyValue("--bg"));
    const flow = hex(css.getPropertyValue("--flow"));
    if (bg && flow) drawU.uFlow.value = flow.map((c, i) => clamp(light ? bg[i] - c : bg[i] + c, 0, 1));
  };
  applyTheme();
  const themeWatch = new MutationObserver(() => {
    fillPortrait();
    applyTheme();
  });
  themeWatch.observe(root, { attributes: true, attributeFilter: ["class"] });

  // Pointer: tilt the shape towards it, push and stir dots. Drag a stage to turn it.
  const pointer = { x: -1e4, y: -1e4, lx: -1e4, ly: -1e4, nx: 0, ny: 0, on: 0, target: 0, vx: 0, vy: 0 };
  // A touch on a stage is only a drag once it clearly goes sideways; until then (and if it
  // goes up or down) it is the page's scroll, and the shape is left alone.
  const spin = { yaw: 0, pitch: 0, vyaw: 0, dragging: false, pending: false, touch: false, lastX: 0, lastY: 0, x0: 0, y0: 0 };
  const onMove = (e: PointerEvent) => {
    pointer.x = e.clientX;
    pointer.y = e.clientY;
    pointer.nx = (e.clientX / vw) * 2 - 1;
    pointer.ny = (e.clientY / vh) * 2 - 1;
    if (spin.pending) {
      const ax = Math.abs(e.clientX - spin.x0);
      const ay = Math.abs(e.clientY - spin.y0);
      if (ax > 10 && ax > ay * 1.5) {
        spin.pending = false;
        spin.dragging = true;
        root.dataset.dragging = "true";
      } else if (ay > 10) {
        spin.pending = false;
      }
    }
    pointer.target = e.pointerType === "mouse" || spin.dragging ? 1 : 0;
    if (spin.dragging) {
      const dx = e.clientX - spin.lastX;
      const dy = e.clientY - spin.lastY;
      spin.vyaw = dx * 0.008;
      spin.yaw += dx * 0.008;
      // Touch turns the shape sideways only, so a drag never fights the scroll.
      if (!spin.touch) spin.pitch = clamp(spin.pitch + dy * 0.005, -0.8, 0.8);
    }
    spin.lastX = e.clientX;
    spin.lastY = e.clientY;
  };
  const onLeave = () => (pointer.target = 0);
  const onDown = (e: PointerEvent) => {
    if ((e.target as Element | null)?.closest("[data-drag]")) {
      spin.touch = e.pointerType !== "mouse";
      spin.lastX = spin.x0 = e.clientX;
      spin.lastY = spin.y0 = e.clientY;
      if (spin.touch) {
        spin.pending = true;
        return;
      }
      spin.dragging = true;
      root.dataset.dragging = "true";
    }
  };
  const onUp = (e: PointerEvent) => {
    const wasPending = spin.pending;
    spin.pending = false;
    if (spin.dragging) {
      spin.dragging = false;
      delete root.dataset.dragging;
      if (e.pointerType !== "mouse") pointer.target = 0;
      return;
    }
    // A click on empty page sends a ring through the dots.
    const target = e.target as Element | null;
    if (wasPending || e.pointerType !== "mouse" || target?.closest("a, button, input, [role=tab], table, video")) return;
    velU.uShock.value = [(e.clientX - vw / 2) * wpp, -(e.clientY - vh / 2) * wpp, time, 1];
  };
  window.addEventListener("pointermove", onMove, { passive: true });
  window.addEventListener("pointerdown", onDown, { passive: true });
  window.addEventListener("pointerup", onUp, { passive: true });
  window.addEventListener("pointercancel", onUp, { passive: true });
  root.addEventListener("pointerleave", onLeave);

  // The clock: the visitor's own time, redrawn when the minute turns; the seconds run in the
  // shader. The minute comes from the same source as the caption under the clock, so the two
  // turn together.
  let shownMinute = "";
  const updateClock = () => {
    const now = new Date();
    shared.uSec.value = now.getSeconds() + now.getMilliseconds() / 1000;
    const key = getClockTime().local.replace(":", "");
    if (key === shownMinute) return;
    shownMinute = key;
    shared.uClockW.value = layoutClock(key, clockData, slots);
    tClock.needsUpdate = true;
  };

  // Frame state.
  let time = 0;
  let started = false;
  let current = 0;
  // A switch waiting on its match (the index of the scene), or -1.
  let matching = -1;
  let lastB: [number, number, number] | null = null;
  let state: SceneState | null = null;
  let visible = !document.hidden;
  // Adaptive resolution. Most of a frame's cost is fill (dots × pixels), so if frames run
  // long for a while, draw at a lower pixel ratio, a step at a time, never below 1. The
  // dots keep their size on screen; they are only drawn with fewer pixels.
  let frameMs = 16.7;
  let slowFor = 0;
  let settleUntil = 0;
  const adapt = (dtMs: number) => {
    if (time < settleUntil) return;
    frameMs += (dtMs - frameMs) * 0.05;
    if (dpr <= 1) {
      // Already at the lowest resolution and still under ~20 fps (a software renderer, or a
      // GPU that cannot keep up): stop, and let the page show its still fallbacks. A page
      // that scrolls smoothly beats dots that stutter.
      slowFor = frameMs > 50 ? slowFor + dtMs : 0;
      if (slowFor > 4000) giveUp();
      return;
    }
    slowFor = frameMs > 24 ? slowFor + dtMs : 0;
    if (slowFor < 1500) return;
    dpr = Math.max(1, dpr - 0.25);
    renderer.setPixelRatio(dpr);
    renderer.setSize(vw, vh, false);
    drawU.uDpr.value = dpr;
    // Give the new size a moment to show what it costs before judging again.
    slowFor = 0;
    frameMs = 16.7;
    settleUntil = time + 1.5;
  };
  const onVis = () => {
    visible = !document.hidden;
    // The first frames back from a hidden tab are not a fair measure.
    settleUntil = time + 1;
  };
  document.addEventListener("visibilitychange", onVis);
  const stopScenes = onScenes((s) => (state = s));

  // The boot sequence (first visit): the command is typed full screen, then becomes the page.
  const BOOT = -1;
  // Kept short: every first-time visitor waits through it before seeing the hero.
  // About 1 s from the first frame to the hand-over; layout.tsx caps the whole boot at 1.5 s.
  const TYPE_AT = 0.1;
  const PER_CHAR = 0.025;
  const HOLD = 0.3;
  // Seconds of boot shown so far. It advances by real frame time, so a slow device does not
  // stretch the sequence, but at most 0.1s a frame, so a stall (the GPU finishing its shader
  // compiles, a few frames in) pauses the typing instead of skipping it.
  let bootT = 0;
  // Nothing counts as on screen until frames come back to back.
  let drawn = 0;
  let lastDraw = 0;
  let bootLayout: BootLayout | null = null;
  const bootStage = (): [number, number, number] => [0, 0, vh * 0.5 * wpp];

  const start = () => {
    if (started) return;
    if (!state) {
      requestAnimationFrame(start);
      return;
    }
    started = true;
    fillPortrait();
    const booting = root.dataset.intro === "play" && !reduce;
    if (booting) {
      const lines = vw / vh < 0.9 ? ["$ pm0 start", "portfolio"] : ["$ pm0 start portfolio"];
      bootLayout = layoutBoot(lines, textData, slots, vw / vh);
      tText.needsUpdate = true;
      shared.uChars.value = bootLayout.chars;
      current = BOOT;
      if (!compiled) {
        posVar.material = bootPos;
        velVar.material = bootVel;
      }
      // Every dot starts where the loading caret was, in the middle of the screen.
      burst([0, 0, 0.0001]);
    } else {
      current = state.active;
      if (root.dataset.intro === "play") root.dataset.intro = "done";
      if (!reduce) burst(stageOf(state.scenes[current]));
    }
    opts.onReady?.();
  };

  // Wait for the photo (not for long), then burst.
  const photoReady = loadPortrait(opts.portrait)
    .then((d) => {
      photo = d;
      if (started) fillPortrait();
    })
    .catch(() => {});
  if (root.dataset.intro === "play") start();
  else Promise.all([compileFull(), Promise.race([photoReady, new Promise((r) => setTimeout(r, 1500))])]).then(start);

  const spec = (i: number) =>
    i === BOOT || !state
      ? { kind: KINDS.boot, stage: bootStage(), alpha: 1 }
      : { kind: KINDS[state.scenes[i].kind] ?? 0, stage: stageOf(state.scenes[i]), alpha: state.scenes[i].alpha };

  const switchTo = (i: number, flying: boolean) => {
    matching = -1;
    current = i;
    shared.uSwitch.value = time;
    shared.uFlyOn.value = flying ? 1 : 0;
    // Every part lands at full strength; the ones outside the first step then ease back.
    shared.uStepW.value = [1, 1, 1, 1];
    lastB = null;
  };

  /*
   * The story of the current scene (lib/scene-steps.ts): its clock starts as the dots land.
   * The step that is playing lights its facts in the text beside the stage (data-fact on the
   * scene's element, touched only when the step changes), and the scene's labels follow its
   * parts on screen (a transform written only when one moves).
   */
  const labelLayer = document.querySelector<HTMLElement>(".scene-labels");
  let labels: { el: HTMLElement; spec: SceneLabel; x: number; y: number; on: boolean }[] = [];
  let labelsFor: SceneInfo | null = null;
  let factEl: HTMLElement | null = null;
  let factKey = "";
  const showFacts = (el: HTMLElement | null, facts: number[]) => {
    const key = reduce ? "" : facts.join(" ");
    if (el === factEl && key === factKey) return;
    if (factEl && factEl !== el) delete factEl.dataset.fact;
    factEl = el;
    factKey = key;
    if (!el) return;
    if (key) el.dataset.fact = key;
    else delete el.dataset.fact;
  };
  const buildLabels = (scene: SceneInfo | null, script: SceneScript | undefined) => {
    labelsFor = scene;
    labels = [];
    if (!labelLayer) return;
    labelLayer.replaceChildren(
      ...(script?.labels ?? []).map((spec) => {
        const el = document.createElement("span");
        el.className = "scene-label";
        el.dataset.side = spec.side ?? "above";
        el.textContent = spec.text;
        labels.push({ el, spec, x: NaN, y: NaN, on: false });
        return el;
      }),
    );
  };
  const tellStory = (s: SceneState, dt: number) => {
    const scene = current === BOOT ? null : (s.scenes[current] ?? null);
    const script = scene ? scripts[scene.kind] : undefined;
    if (scene !== labelsFor) buildLabels(scene, script);
    if (!script || !scene) {
      showFacts(null, []);
      return;
    }
    const since = time - shared.uSwitch.value - 0.5;
    let loop = Math.floor(Math.max(0, since) / script.length);
    let story = Math.max(0, since) - loop * script.length;
    if (reduce) {
      story = script.still;
      loop = 0;
    }
    shared.uStory.value = story;
    shared.uLoop.value = loop;
    const k = stepAt(script, story);
    const w = shared.uStepW.value;
    for (let j = 0; j < 4; j++) w[j] = reduce ? 1 : damp(w[j], j === k ? 1 : 0, 5, dt);
    showFacts(scene.el, script.steps[k].facts);

    // Labels: on once the shape has landed, each in its step.
    const st = stageOf(scene);
    const [ry, rx] = shared.uRot.value;
    for (const l of labels) {
      // Reduced motion shows the settled shape, so only the labels that hold in every step.
      const on = since > 0.1 && (l.spec.step === undefined || (!reduce && l.spec.step === k));
      if (on) {
        const local = typeof l.spec.at === "function" ? l.spec.at(loop) : l.spec.at;
        const q = rotY(ry, rotX(rx, script.place(local, shared.uTime.value)));
        const persp = CAM_Z / (CAM_Z - q[2] * st[2]);
        const x = vw / 2 + ((st[0] + q[0] * st[2]) * persp) / wpp;
        const y = vh / 2 - ((st[1] + q[1] * st[2]) * persp) / wpp;
        if (!(Math.abs(x - l.x) <= 0.5 && Math.abs(y - l.y) <= 0.5)) {
          l.el.style.transform = `translate3d(${x.toFixed(1)}px, ${y.toFixed(1)}px, 0)`;
          l.x = x;
          l.y = y;
        }
      }
      if (on !== l.on) {
        l.on = on;
        l.el.classList.toggle("on", on);
      }
    }
  };

  /* A new scene: match the dots to it, then send them. Until the match is back (a frame or
     two) they stay in the last scene. */
  const beginSwitch = (i: number) => {
    if (posVar.material === bootPos && compiled) {
      // Leaving the boot: the full passes are ready, so match on them.
      posVar.material = fullPos;
      velVar.material = fullVel;
    }
    if (reduce || !probeRT || posVar.material !== fullPos) {
      switchTo(i, false);
      return;
    }
    matching = i;
    const next = spec(i);
    velU.uKindP.value = next.kind;
    velU.uStageP.value = next.stage;
    velU.uAlphaP.value = next.alpha;
    velU.uProbe.value = 1;
    gpu.doRenderTarget(velVar.material, probeRT);
    velU.uProbe.value = 0;
    let done = false;
    const finish = (ok: boolean) => {
      if (done || disposed) return;
      done = true;
      if (ok) {
        try {
          match(next.stage);
        } catch {
          ok = false;
        }
      }
      switchTo(i, ok);
    };
    // A hidden tab can hold the readback up; never let a switch wait on it.
    window.setTimeout(() => finish(false), 250);
    Promise.all([
      renderer.readRenderTargetPixelsAsync(gpu.getCurrentRenderTarget(posVar), 0, 0, S, S, readPos),
      renderer.readRenderTargetPixelsAsync(probeRT, 0, 0, S, S, readTarget),
    ]).then(
      () => finish(true),
      () => finish(false),
    );
  };

  const stopTick = addTick((_now, dtMs) => {
    if (!visible || !state || !started) return;
    resize();
    const s = state;
    const dt = Math.min(dtMs / 1000, 1 / 30);
    time += dt;
    shared.uTime.value = reduce ? 14 : time;
    shared.uDt.value = dt;
    shared.uWpp.value = wpp;
    updateClock();
    drawU.uScroll.value = s.scrollY;
    drawU.uView.value = [viewH * camera.aspect, viewH];

    if (current === BOOT && bootLayout) {
      // Type the command, hold a beat, then hand over to the page: once the full passes are
      // ready, with the cursor blinking until then.
      if (root.dataset.webgl) bootT += Math.min((performance.now() - lastDraw) / 1000, 0.1);
      const bt = bootT;
      if (bt > TYPE_AT + bootLayout.chars * PER_CHAR) compileFull();
      const typed = Math.max(0, Math.min(bootLayout.chars, Math.floor((bt - TYPE_AT) / PER_CHAR)));
      shared.uTyped.value = typed;
      shared.uCursor.value = bootLayout.cursors[typed];
      // Also hand over if the page's own watchdog already ended the intro.
      if ((compiled && bt > TYPE_AT + bootLayout.chars * PER_CHAR + HOLD) || root.dataset.intro !== "play") {
        root.dataset.intro = "done";
        if (matching < 0) beginSwitch(s.active);
      }
    } else if (s.active !== current && matching < 0) {
      beginSwitch(s.active);
    }
    tellStory(s, dt);
    const B = spec(current);
    const stB = B.stage;
    posU.uShiftB.value = lastB ? [stB[0] - lastB[0], stB[1] - lastB[1], 0] : [0, 0, 0];
    lastB = stB;
    shared.uKindB.value = B.kind;
    shared.uStageB.value = stB;
    shared.uAlphaB.value = B.alpha;

    // Pointer, and how fast it is moving.
    pointer.on = damp(pointer.on, reduce ? 0 : pointer.target, 6, dt);
    const tracked = pointer.lx > -1e3;
    pointer.vx = damp(pointer.vx, tracked ? ((pointer.x - pointer.lx) * wpp) / dt : 0, 12, dt);
    pointer.vy = damp(pointer.vy, tracked ? (-(pointer.y - pointer.ly) * wpp) / dt : 0, 12, dt);
    pointer.lx = pointer.x;
    pointer.ly = pointer.y;
    velU.uPointer.value = [(pointer.x - vw / 2) * wpp, -(pointer.y - vh / 2) * wpp, pointer.on];
    velU.uPointerVel.value = [clamp(pointer.vx, -8, 8), clamp(pointer.vy, -8, 8)];

    if (!spin.dragging) {
      // Let go: keep turning a moment, then settle back.
      spin.yaw += spin.vyaw;
      spin.vyaw *= Math.pow(0.9, dt * 60);
      spin.yaw = damp(spin.yaw, 0, 1.4, dt);
      spin.pitch = damp(spin.pitch, 0, 2, dt);
    }
    const tilt = coarse ? 0 : pointer.on;
    const [ry, rx] = shared.uRot.value;
    shared.uRot.value = reduce
      ? [0, 0]
      : [damp(ry, pointer.nx * 0.35 * tilt + spin.yaw, 5, dt), damp(rx, pointer.ny * 0.2 * tilt + spin.pitch, 5, dt)];

    if (posVar.material === bootPos && (compiled || current !== BOOT)) {
      // The full passes are ready (or the boot was cut short, and the page cannot wait).
      posVar.material = fullPos;
      velVar.material = fullVel;
    }
    gpu.compute();
    drawU.tPos.value = gpu.getCurrentRenderTarget(posVar).texture;
    drawU.tVel.value = gpu.getCurrentRenderTarget(velVar).texture;
    renderer.render(scene, camera);
    // Only once frames flow is something on screen: the loading caret gives way, and the boot
    // clock starts.
    const at = performance.now();
    if (at - lastDraw < 100) drawn++;
    lastDraw = at;
    if (drawn >= 3 && !root.dataset.webgl) root.dataset.webgl = "on";
    // Not during the boot, or the first seconds while shaders finish compiling.
    if (current !== BOOT && time > 3) adapt(dtMs);
  }, 2);

  let disposed = false;
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    stopTick();
    stopScenes();
    themeWatch.disconnect();
    showFacts(null, []);
    labelLayer?.replaceChildren();
    window.removeEventListener("pointermove", onMove);
    window.removeEventListener("pointerdown", onDown);
    window.removeEventListener("pointerup", onUp);
    window.removeEventListener("pointercancel", onUp);
    root.removeEventListener("pointerleave", onLeave);
    document.removeEventListener("visibilitychange", onVis);
    gpu.dispose();
    bootPos.dispose();
    bootVel.dispose();
    warmQuad.dispose();
    geo.dispose();
    material.dispose();
    tSeed.dispose();
    tExtra.dispose();
    tPortrait.dispose();
    tClock.dispose();
    tText.dispose();
    tFly.dispose();
    probeRT?.dispose();
    renderer.dispose();
  };

  // The canvas fades out (CSS, on data-webgl), then everything is released.
  function giveUp() {
    if (disposed) return;
    root.dataset.webgl = "off";
    stopTick();
    window.setTimeout(dispose, 400);
  }

  return dispose;
}
