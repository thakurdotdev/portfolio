/*
 * Each project and chapter scene tells a short story in steps, and each step lights up the
 * facts it shows in the text beside it. The shaders (components/world/shaders.ts) time their
 * motion off the same story clock, so the step times below must match the times written in
 * each scene's form() block.
 *
 *   length  seconds before the story loops
 *   steps   when each step starts, and which of the scene's facts (0-based) it shows
 *   still   the moment shown with reduced motion: every part in place
 *   labels  tiny mono labels on the scene's parts, in the form's own unit space. A label
 *           with `step` shows only during that step.
 *   place   the form's own turn and scale, as at the end of its form() block
 */

export type Vec3 = [number, number, number];

export interface SceneLabel {
  text: string;
  at: Vec3 | ((loop: number) => Vec3);
  /** Which side of the point the label sits on. */
  side?: "above" | "below" | "left" | "right";
  step?: number;
}

export interface SceneScript {
  length: number;
  steps: { at: number; facts: number[] }[];
  still: number;
  labels: SceneLabel[];
  place: (p: Vec3, t: number) => Vec3;
}

/* The GLSL matrices in shaders.ts, applied to a point. */
export const rotX = (a: number, [x, y, z]: Vec3): Vec3 => [x, Math.cos(a) * y - Math.sin(a) * z, Math.sin(a) * y + Math.cos(a) * z];
export const rotY = (a: number, [x, y, z]: Vec3): Vec3 => [Math.cos(a) * x + Math.sin(a) * z, y, -Math.sin(a) * x + Math.cos(a) * z];
const scale = (k: number, [x, y, z]: Vec3): Vec3 => [x * k, y * k, z * k];
const add = ([x, y, z]: Vec3, [a, b, c]: Vec3): Vec3 => [x + a, y + b, z + c];

export const scripts: Record<string, SceneScript> = {
  // git push -> BullMQ queue -> build -> live, then uptime checks.
  pipeline: {
    length: 6,
    steps: [
      { at: 0, facts: [0] },
      { at: 2, facts: [1] },
      { at: 4, facts: [2] },
    ],
    still: 3.7,
    labels: [
      { text: "git push", at: [-0.92, 0.5, 0], side: "above" },
      { text: "BullMQ queue", at: [-0.5, -0.05, 0], side: "below" },
      { text: "build", at: [0.1, 0.31, 0], side: "above" },
      { text: "live", at: [0.78, 0.25, 0], side: "above" },
    ],
    place: (p) => scale(0.9, rotY(-0.3, rotX(0.1, add(p, [-0.04, 0, 0])))),
  },

  // The daemon (its memory), a status check, a zero-downtime reload.
  supervisor: {
    length: 6.6,
    steps: [
      { at: 0, facts: [0, 1] },
      { at: 2.2, facts: [2] },
      { at: 4.4, facts: [] },
    ],
    still: 1,
    labels: [
      { text: "port", at: [-0.72, -0.17, 0], side: "below" },
      { text: "pm0 daemon", at: [0.78, -0.14, 0], side: "below" },
      { text: "app · cgroup", at: [0.3, -0.66, 0], side: "below" },
      { text: "reload, no downtime", at: (loop) => [0.42, 0.54 - (loop % 4) * 0.36, 0], side: "right", step: 2 },
    ],
    place: (p) => scale(0.92, rotY(-0.55, rotX(0.28, p))),
  },

  // The tunnel from localhost, requests through it, the public address.
  tunnel: {
    length: 6,
    steps: [
      { at: 0, facts: [0] },
      { at: 2, facts: [1] },
      { at: 4, facts: [2] },
    ],
    still: 3,
    labels: [
      { text: "localhost", at: [-0.62, -0.25, 0.3], side: "below" },
      { text: "ssh -R tunnel", at: [-0.03, 0.4, 0.06], side: "above" },
      { text: "you.tunl.online", at: [0.54, -0.18, 0], side: "below" },
    ],
    place: (p) => scale(0.92, rotY(-0.25, rotX(0.08, p))),
  },

  // Synced playback, a WebRTC call, pause for everyone.
  room: {
    length: 12.6,
    steps: [
      { at: 0, facts: [0] },
      { at: 4.5, facts: [1] },
      { at: 8, facts: [0] },
    ],
    still: 3,
    labels: [
      { text: "sync room", at: [-0.24, 0.5, -0.12], side: "left" },
      { text: "WebRTC call", at: [0, 0.7, 0], side: "above", step: 1 },
      { text: "pause, for all", at: [0.81, 0.15, 0], side: "below", step: 2 },
    ],
    place: (p, t) => scale(0.85, rotY(0.1 * Math.sin(t * 0.17), rotX(-0.16, add(p, [0.1, 0, 0])))),
  },

  // Intake, auto-assign, escalate.
  workflow: {
    length: 6,
    steps: [
      { at: 0, facts: [0] },
      { at: 2, facts: [1] },
      { at: 4, facts: [2] },
    ],
    still: 1,
    labels: [
      { text: "intake", at: [-0.45, -0.13, 0], side: "below" },
      { text: "auto-assign", at: [-0.05, -0.13, 0], side: "below" },
      { text: "escalate", at: [0.35, 0.62, 0], side: "above" },
    ],
    place: (p) => scale(1.05, rotX(-0.3, rotY(0.35, p))),
  },

  // Tenant writes into the outbox, the central read database, fast reads.
  outbox: {
    length: 6,
    steps: [
      { at: 0, facts: [0] },
      { at: 2, facts: [1] },
      { at: 4, facts: [2] },
    ],
    still: 4.5,
    labels: [
      { text: "tenant DBs", at: [-0.72, 0.85, 0], side: "above" },
      { text: "outbox", at: [-0.05, 0.3, 0.18], side: "above" },
      { text: "read DB", at: [0.55, 0.42, 0], side: "above" },
    ],
    place: (p, t) => rotX(0.28, rotY(-0.3 + Math.sin(t * 0.2) * 0.1, p)),
  },

  // RSA key exchange, AES-GCM payload, a new key per session.
  encrypt: {
    length: 6,
    steps: [
      { at: 0, facts: [0] },
      { at: 2, facts: [1] },
      { at: 4, facts: [2] },
    ],
    still: 3.95,
    labels: [
      { text: "client", at: [-0.62, -0.38, 0], side: "below" },
      { text: "server", at: [0.62, -0.38, 0], side: "below" },
      { text: "RSA key exchange", at: [0, 0.78, 0], side: "above", step: 0 },
      { text: "AES-GCM", at: [0, 0.2, 0], side: "above", step: 1 },
      { text: "new key per session", at: [-0.62, 0.62, 0], side: "above", step: 2 },
    ],
    place: (p) => rotX(-0.2, rotY(0.25, p)),
  },

  // Applications, the KYC/AML gate, the services beyond.
  screen: {
    length: 6,
    steps: [
      { at: 0, facts: [0] },
      { at: 2, facts: [1] },
      { at: 4, facts: [2] },
    ],
    still: 3,
    labels: [
      { text: "KYC / AML", at: [0, 0.36, 0], side: "above" },
      { text: "flagged", at: [0, -0.7, 0], side: "below" },
      { text: "third-party APIs", at: [1, 0, 0], side: "right", step: 2 },
    ],
    place: (p) => scale(0.82, rotY(-0.5, rotX(0.15, p))),
  },

  // Messages both ways, an image, someone typing.
  chat: {
    length: 6,
    steps: [
      { at: 0, facts: [0] },
      { at: 3, facts: [1] },
      { at: 4.5, facts: [2] },
    ],
    still: 2.9,
    labels: [
      { text: "image", at: [-0.3, -0.52, 0], side: "right", step: 1 },
      { text: "typing…", at: [-0.5, -0.74, 0], side: "right", step: 2 },
    ],
    place: (p) => rotY(0.2, p),
  },
};

/** The step playing at `story` seconds into a script. */
export function stepAt(script: SceneScript, story: number) {
  let k = 0;
  for (let i = 0; i < script.steps.length; i++) if (story >= script.steps[i].at) k = i;
  return k;
}
