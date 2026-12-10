// MarsMapGen — makes a sandbox from a seed. Line-by-line port of webxr/src/mapgen.js
// (webxr-main ede14c15, unchanged by balance version 2 in c3416bc5): the same rules, numbers and
// random sequence, so a map number gives the same map in both versions.
// Owns: generateBoard(seed) -> a BoardLayout (the shape of board.json) plus a colour per grid
// point, randomSeed(). Design: docs/MapGen-Design.md.
// Must not: touch the scene, or use Math.random inside generateBoard.
//
// Units are game units (1 = 50 cm on the table). +z is the player's side.
// Float32Array is kept where WebXR uses it: the heights are rounded through float32 there too.

import {BoardLayout, ResourceDef} from "./MarsData"

const WIDTH = 1.225
const DEPTH = 1.12
const NX = 73
const NZ = 67
const STEP = WIDTH / (NX - 1)
const X0 = -WIDTH / 2
const Z0 = -DEPTH / 2
const EDGE = 0.012 // half-width of a cliff face: about 1.5 grid cells, so nearly vertical
const FRONT = DEPTH / 2 - 0.22 // nothing tall beyond this z: the hand row is there
const FLAT = 0.5 // slopes below this can be built on
const CLIFF = 1.2 // slopes above this are cliff faces
const VALLEY = 0.14 // ground below this is the valley floor
const MAX_TRIES = 20

// the models already in world.glb, by kind (resource_N)
const MODELS: Record<string, number[]> = {
  OreNode: [0, 1, 2, 3, 4, 5, 6, 7, 11, 17, 18, 19, 20, 21, 22, 23, 24, 25, 28, 29, 30, 31, 32, 33, 34, 35],
  GasNode: [8, 9, 10, 12, 13, 14, 15, 16, 26, 27],
  CrystalVein: [100, 101, 102, 103, 104, 105, 106, 107, 108],
  IceCloud: [200, 201, 202, 203, 204, 205],
}

// The two colours of the Unity ground (linear), and one halfway between them.
const PALE = [1, 1, 1]
const RUST = [0.876, 0.422, 0.253]
const SAND = [0.95, 0.74, 0.64]

export interface MapStats {
  flat: number
  tops: number
  front: number
  ore: number
  gas: number
  veins: number
  reachable: number
  clouds: number
  highClouds: number
  mesas: number
  ledges: number
  pillars: number
}

/** A generated map: a BoardLayout plus what WebXR's generateBoard returns besides. */
export interface GeneratedBoard extends BoardLayout {
  /** linear RGB per grid point (nx * nz * 3) */
  colors: Float32Array
  stats: MapStats
  /** the fairness rules this map fails (empty when it passes) */
  problems: string[]
  /** the number asked for */
  seed: number
  /** how many numbers were tried (seed, seed + 1, ...) */
  tries: number
}

export function mulberry32(a: number): () => number {
  return () => {
    a |= 0
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** A random 4-digit map number. */
export const randomSeed = (): number => 1000 + Math.floor(Math.random() * 9000)

const clamp = (v: number, a: number, b: number): number => Math.min(b, Math.max(a, v))
const smooth = (e0: number, e1: number, v: number): number => {
  const t = clamp((v - e0) / (e1 - e0), 0, 1)
  return t * t * (3 - 2 * t)
}

/** Smooth value noise, -1..1. */
function makeNoise(rng: () => number): (x: number, y: number) => number {
  const p = new Float32Array(256)
  for (let i = 0; i < 256; i++) p[i] = rng() * 2 - 1
  const at = (i: number, j: number) => p[(Math.imul(i, 73) + Math.imul(j, 151) + Math.imul(i ^ j, 37)) & 255]
  return (x, y) => {
    const i = Math.floor(x)
    const j = Math.floor(y)
    const u = x - i
    const v = y - j
    const su = u * u * (3 - 2 * u)
    const sv = v * v * (3 - 2 * v)
    const a = at(i, j) + (at(i + 1, j) - at(i, j)) * su
    const b = at(i, j + 1) + (at(i + 1, j + 1) - at(i, j + 1)) * su
    return a + (b - a) * sv
  }
}

/**
 * The map for `seed`. A map that fails the fairness check is replaced by that of seed + 1 (up
 * to 20 times), so the result still only depends on the seed. `tries` and `problems` say how
 * it went; `seed` stays the one asked for.
 */
export function generateBoard(seed: number): GeneratedBoard {
  let map: GeneratedBoard | null = null
  for (let t = 0; t < MAX_TRIES; t++) {
    const next = attempt(seed + t)
    next.tries = t + 1
    // keep the least bad one in case none passes
    if (!map || next.problems.length < map.problems.length) map = next
    if (!next.problems.length) break
  }
  map!.seed = seed
  return map!
}

interface Circle {
  x: number
  z: number
  r: number
}

interface Mesa {
  circles: Circle[]
  cx: number
  cz: number
  top: number
  ledge: {width: number; h: number} | null
  face: number
}

interface Pillar {
  r: number
  h: number
  phase: number
  x: number
  z: number
}

function attempt(seed: number): GeneratedBoard {
  const rng = mulberry32(seed)
  const R = (a: number, b: number) => a + rng() * (b - a)
  const RI = (a: number, b: number) => a + Math.floor(rng() * (b - a + 1))
  const pick = <T>(list: T[]): T => list[Math.floor(rng() * list.length)]
  const noise = makeNoise(rng)
  const n1 = R(0, 99)
  const n2 = R(0, 99)
  const n3 = R(0, 99)

  // ---- mesas: each a union of circles along the back and the sides
  // (array literals evaluate in order, so the R() calls run in the same order as in WebXR)
  const anchors = [
    [-0.42, -0.4], [0.42, -0.4], // back corners
    [-0.02 + R(-0.06, 0.06), -0.46], // back, middle
    [-0.54, R(-0.08, 0.06)], [0.54, R(-0.08, 0.06)], // sides
  ]
  const layouts = [[0, 1], [0, 4], [1, 3], [0, 1, 2], [0, 1, 3], [0, 1, 4], [2, 3, 4], [0, 2, 4], [1, 2, 3]]
  const chosen = pick(layouts)
  const mesas: Mesa[] = chosen.map((a) => {
    const [ax, az] = anchors[a]
    const most = chosen.length === 3 ? 3 : 4
    const count = RI(2, most)
    const circles: Circle[] = []
    let x = ax
    let z = az
    for (let i = 0; i < count; i++) {
      const r = R(0.12, chosen.length === 3 ? 0.2 : 0.22)
      circles.push({x, z: Math.min(z, FRONT - r - 0.03), r})
      const dir = R(0, Math.PI * 2)
      const step = R(0.08, 0.14)
      x = clamp(x + Math.cos(dir) * step, -0.6, 0.6)
      z = clamp(z + Math.sin(dir) * step * 0.7, -0.55, 0.12)
    }
    const cx = circles.reduce((s, c) => s + c.x, 0) / count
    const cz = circles.reduce((s, c) => s + c.z, 0) / count
    const top = R(0.31, 0.41)
    return {
      circles,
      cx,
      cz,
      top,
      ledge: rng() < 0.5 ? {width: R(0.06, 0.1), h: top * R(0.45, 0.55)} : null,
      // the side of the mesa that faces the middle of the valley
      face: Math.atan2(0.08 - cz, 0 - cx),
    }
  })
  const gaps = mesas.map((_, i) => mesas.map((__, j) => (i < j ? R(0.14, 0.2) : 0)))
  const gapOf = (i: number, j: number) => (i < j ? gaps[i][j] : gaps[j][i])

  // distance to the outline of mesa m (negative inside), outline roughened by noise
  const rawDist = (m: Mesa, x: number, z: number) => {
    let d = Infinity
    for (const c of m.circles) d = Math.min(d, Math.hypot(x - c.x, z - c.z) - c.r)
    return d
  }
  const rough = (x: number, z: number) => 0.012 * noise(x * 16 + n3, z * 16 - n3)
  // neighbours keep a canyon between them: each mesa ends half a gap short of the midline
  const mesaDist = (i: number, x: number, z: number) => {
    const own = rawDist(mesas[i], x, z)
    let d = own
    for (let j = 0; j < mesas.length; j++) {
      if (j !== i) d = Math.max(d, (own - rawDist(mesas[j], x, z) + gapOf(i, j)) / 2)
    }
    return d + rough(x, z)
  }
  // how much of `ledge.width` applies here: all of it on the valley side, none at the back
  const ledgeDist = (i: number, x: number, z: number) => {
    const m = mesas[i]
    const a = Math.atan2(z - m.cz, x - m.cx) - m.face
    return mesaDist(i, x, z) + m.ledge!.width * smooth(-0.1, 0.35, Math.cos(a))
  }
  // The width of a cliff must not depend on how the distances above are put together, so a
  // distance is turned into a real one by its own slope.
  const solid = (f: (i: number, x: number, z: number) => number, i: number, x: number, z: number) => {
    const d = f(i, x, z)
    if (Math.abs(d) > 0.06) return d < 0 ? 1 : 0
    const e = 0.004
    const gx = (f(i, x + e, z) - f(i, x - e, z)) / (2 * e)
    const gz = (f(i, x, z + e) - f(i, x, z - e)) / (2 * e)
    return smooth(EDGE, -EDGE, d / clamp(Math.hypot(gx, gz), 0.25, 4))
  }
  const anyMesa = (x: number, z: number) => {
    let d = Infinity
    for (let i = 0; i < mesas.length; i++) d = Math.min(d, mesaDist(i, x, z))
    return d
  }

  // ---- rock pillars in the valley
  const pillars: Pillar[] = []
  const wanted = RI(0, 2)
  for (let t = 0; t < 60 && pillars.length < wanted; t++) {
    const p: Pillar = {r: R(0.06, 0.08), h: R(0.25, 0.32), phase: R(0, 6), x: 0, z: 0}
    p.x = R(-0.45, 0.45)
    p.z = R(-0.35, FRONT - p.r - 0.02)
    if (anyMesa(p.x, p.z) - p.r < 0.15) continue
    if (pillars.some((o) => Math.hypot(o.x - p.x, o.z - p.z) < o.r + p.r + 0.15)) continue
    pillars.push(p)
  }
  const pillarDist = (p: Pillar, x: number, z: number) =>
    Math.hypot(x - p.x, z - p.z) - (p.r + 0.006 * Math.sin(Math.atan2(z - p.z, x - p.x) * 5 + p.phase))

  // ---- heights
  const ground = (x: number, z: number) =>
    0.07 + 0.021 * noise(x / 0.25 + n1, z / 0.25 + n1) + 0.009 * noise(x / 0.1 + n2, z / 0.1 - n2)
  const heights = new Float32Array(NX * NZ)
  for (let j = 0; j < NZ; j++) {
    for (let i = 0; i < NX; i++) {
      const x = X0 + i * STEP
      const z = Z0 + j * STEP
      const h0 = ground(x, z)
      let h = h0
      if (z < FRONT) {
        for (let k = 0; k < mesas.length; k++) {
          const m = mesas[k]
          const on = solid(mesaDist, k, x, z)
          if (!on) continue
          const top = m.top + 0.3 * (h0 - 0.07)
          let lvl: number
          if (m.ledge) {
            const low = m.ledge.h + 0.3 * (h0 - 0.07)
            lvl = h0 + (low - h0) * on + (top - low) * Math.min(on, solid(ledgeDist, k, x, z))
          } else {
            lvl = h0 + (top - h0) * on
          }
          h = Math.max(h, lvl)
        }
        for (const p of pillars) {
          const d = pillarDist(p, x, z)
          if (d < EDGE) h = Math.max(h, h0 + (p.h + 0.3 * (h0 - 0.07) - h0) * smooth(EDGE, -EDGE, d))
        }
      }
      heights[j * NX + i] = Math.round(h * 10000) / 10000
    }
  }

  // ---- looking things up on the grid
  const H = (i: number, j: number) => heights[clamp(j, 0, NZ - 1) * NX + clamp(i, 0, NX - 1)]
  // same triangles as Heightfield.at
  const hAt = (x: number, z: number) => {
    const fx = clamp((x - X0) / STEP, 0, NX - 1)
    const fz = clamp((z - Z0) / STEP, 0, NZ - 1)
    const i = Math.min(Math.floor(fx), NX - 2)
    const j = Math.min(Math.floor(fz), NZ - 2)
    const u = fx - i
    const v = fz - j
    const b = H(i + 1, j)
    const c = H(i, j + 1)
    if (u + v <= 1) return H(i, j) + (b - H(i, j)) * u + (c - H(i, j)) * v
    const d = H(i + 1, j + 1)
    return d + (c - d) * (1 - u) + (b - d) * (1 - v)
  }
  const slopes = new Float32Array(NX * NZ)
  for (let j = 0; j < NZ; j++) {
    for (let i = 0; i < NX; i++) {
      slopes[j * NX + i] = Math.max(Math.abs(H(i + 1, j) - H(i - 1, j)), Math.abs(H(i, j + 1) - H(i, j - 1))) / (2 * STEP)
    }
  }
  // the steepest of the four grid points around a place, so nothing lands half on a cliff
  const slopeAt = (x: number, z: number) => {
    const i = clamp(Math.floor((x - X0) / STEP), 0, NX - 2)
    const j = clamp(Math.floor((z - Z0) / STEP), 0, NZ - 2)
    const k = j * NX + i
    return Math.max(slopes[k], slopes[k + 1], slopes[k + NX], slopes[k + NX + 1])
  }
  const inside = (x: number, z: number, m: number) => Math.abs(x) < WIDTH / 2 - m && Math.abs(z) < DEPTH / 2 - m
  const valley = (x: number, z: number, m: number) => inside(x, z, m) && slopeAt(x, z) < FLAT && hAt(x, z) < VALLEY

  // ---- resources
  const resources: ResourceDef[] = []
  const round = (list: number[], n: number) => list.map((v) => Math.round(v * 10 ** n) / 10 ** n)
  let index = 0
  const add = (type: string, p: number[], q: number[], extra: {vfx?: boolean; air?: boolean}) => {
    // (same order as WebXR's object literal: the pick() happens after the caller's R() calls)
    resources.push({index: index++, type, ...extra, model: pick(MODELS[type]), p: round(p, 4), q: round(q, 5)})
  }
  const yawQ = (a: number) => [0, Math.sin(a / 2), 0, Math.cos(a / 2)]
  const apart = (list: number[][], x: number, z: number, d: number) => list.every((o) => Math.hypot(o[0] - x, o[1] - z) >= d)

  // ore: patches on the valley floor
  const ores: number[][] = []
  const oreTotal = RI(20, 28)
  const patches = RI(Math.max(4, Math.ceil(oreTotal / 6)), 6)
  const sizes: number[] = Array(patches).fill(3)
  for (let left = oreTotal - patches * 3; left > 0; ) {
    const k = RI(0, patches - 1)
    if (sizes[k] < 6) {
      sizes[k]++
      left--
    }
  }
  const oreCentres: number[][] = []
  for (const size of sizes) {
    let best: {x: number; z: number; spots: number[][]} | null = null
    for (let t = 0; t < 60 && !best; t++) {
      const x = R(-0.52, 0.52)
      const z = R(-0.45, 0.42)
      if (!valley(x, z, 0.09) || !apart(oreCentres, x, z, 0.2)) continue
      const spots: number[][] = []
      for (let s = 0; s < 60 && spots.length < size; s++) {
        const a = R(0, Math.PI * 2)
        const d = 0.08 * Math.sqrt(rng())
        const px = x + Math.cos(a) * d
        const pz = z + Math.sin(a) * d
        if (valley(px, pz, 0.04) && apart(spots, px, pz, 0.045) && apart(ores, px, pz, 0.045)) spots.push([px, pz])
      }
      if (spots.length === size) best = {x, z, spots}
    }
    if (!best) continue
    oreCentres.push([best.x, best.z])
    for (const [x, z] of best.spots) {
      ores.push([x, z])
      // sunk a little, so a rock on a slope does not hover
      add("OreNode", [x, hAt(x, z) - 0.002, z], yawQ(R(0, Math.PI * 2)), {vfx: false})
    }
  }

  // gas vents: small groups, hovering a little above the ground
  const gas: number[][] = []
  const groups = RI(3, 4)
  const groupSizes: number[] = Array(groups).fill(2)
  for (let left = RI(8, groups === 3 ? 9 : 10) - groups * 2; left > 0; ) {
    const k = RI(0, groups - 1)
    if (groupSizes[k] < 3) {
      groupSizes[k]++
      left--
    }
  }
  const gasCentres: number[][] = []
  for (const size of groupSizes) {
    let done = false
    for (let t = 0; t < 120 && !done; t++) {
      const x = R(-0.52, 0.52)
      const z = R(-0.46, 0.46)
      if (!valley(x, z, 0.06) || !apart(gasCentres, x, z, 0.3) || !apart(gas, x, z, 0.08)) continue
      const spots = [[x, z]]
      for (let s = 0; s < 60 && spots.length < size; s++) {
        const a = R(0, Math.PI * 2)
        const d = R(0.08, 0.14)
        const px = x + Math.cos(a) * d
        const pz = z + Math.sin(a) * d
        if (
          valley(px, pz, 0.05) &&
          apart(spots, px, pz, 0.08) &&
          apart(gas, px, pz, 0.08) &&
          spots.every((o) => Math.hypot(o[0] - px, o[1] - pz) <= 0.14)
        )
          spots.push([px, pz])
      }
      if (spots.length < size) continue
      done = true
      gasCentres.push([x, z])
      for (const [px, pz] of spots) {
        gas.push([px, pz])
        add("GasNode", [px, hAt(px, pz) + R(0.04, 0.08), pz], [0, 0, 0, 1], {vfx: true})
      }
    }
  }

  // crystal veins: on cliff faces, pointing out of the wall
  const veins: {x: number; y: number; z: number}[] = []
  const veinTotal = RI(7, 10)
  const cliffs: number[][] = []
  for (let j = 2; j < NZ - 2; j++) for (let i = 2; i < NX - 2; i++) if (slopes[j * NX + i] > CLIFF) cliffs.push([i, j])
  for (let t = 0; t < 600 && veins.length < veinTotal && cliffs.length; t++) {
    const [i, j] = pick(cliffs)
    const x = X0 + i * STEP
    const z = Z0 + j * STEP
    // downhill, over a wide stencil: the wall's horizontal normal
    let dx = 0
    let dz = 0
    for (let a = -2; a <= 2; a++) {
      for (let b = -2; b <= 2; b++) {
        dx -= a * H(i + a, j + b)
        dz -= b * H(i + a, j + b)
      }
    }
    const len = Math.hypot(dx, dz)
    if (len < 1e-4) continue
    dx /= len
    dz /= len
    if (dz < -0.35) continue // walls that face away from the player
    const top = hAt(x - dx * 0.04, z - dz * 0.04)
    const foot = hAt(x + dx * 0.04, z + dz * 0.04)
    const lo = Math.max(0.15, foot + 0.04)
    const hi = top - 0.05
    if (hi <= lo) continue
    const y = R(lo, hi)
    // walk out of the rock to where the wall is at this height
    let px = x - dx * 0.04
    let pz = z - dz * 0.04
    let n = 0
    while (n < 60 && hAt(px, pz) > y) {
      px += dx * 0.002
      pz += dz * 0.002
      n++
    }
    if (n === 0 || n === 60) continue
    if (!inside(px + dx * 0.05, pz + dz * 0.05, 0.02)) continue
    if (hAt(px + dx * 0.04, pz + dz * 0.04) > y - 0.03) continue // another wall right in front
    if (!veins.every((v) => Math.hypot(v.x - px, v.y - y, v.z - pz) >= 0.12)) continue
    veins.push({x: px, y, z: pz})
    add("CrystalVein", [px - dx * 0.006, y, pz - dz * 0.006], yawQ(Math.atan2(dx, dz)), {})
  }

  // ice clouds: two or more beside a mesa edge or a pillar, the others over the valley
  const clouds: {x: number; y: number; z: number}[] = []
  const cloudTotal = RI(5, 7)
  const cloudFar = (x: number, y: number, z: number) => clouds.every((c) => Math.hypot(c.x - x, c.y - y, c.z - z) >= 0.25)
  const highNear = RI(2, 3)
  let high = 0
  for (let t = 0; t < 900 && clouds.length < cloudTotal; t++) {
    const x = R(-0.52, 0.52)
    const z = R(-0.46, 0.36)
    const h = hAt(x, z)
    const d = Math.min(Math.abs(anyMesa(x, z)), ...pillars.map((p) => Math.abs(pillarDist(p, x, z))))
    if (high < highNear && t < 500) {
      if (d > 0.1) continue
      // reachable by standing on the edge next to it
      let top = 0
      for (let a = 0; a < 12; a++) top = Math.max(top, hAt(x + 0.11 * Math.cos(a * 0.5236), z + 0.11 * Math.sin(a * 0.5236)))
      if (top < 0.2) continue
      const y = R(Math.max(0.3, h + 0.07, top + 0.03), Math.min(0.58, top + 0.15))
      if (y < h + 0.06 || y > 0.58 || y < 0.3 || !cloudFar(x, y, z)) continue
      high++
      clouds.push({x, y, z})
    } else {
      if (h > VALLEY || d < 0.06) continue
      const y = R(0.3, 0.58)
      if (!cloudFar(x, y, z)) continue
      clouds.push({x, y, z})
    }
    const c = clouds[clouds.length - 1]
    add("IceCloud", [c.x, c.y, c.z], [0, 0, 0, 1], {air: true})
  }

  // ---- colours: sand in the valley with rust patches, pale on the mesas
  const colors = new Float32Array(NX * NZ * 3)
  const c = [0, 0, 0]
  for (let k = 0; k < NX * NZ; k++) {
    const x = X0 + (k % NX) * STEP
    const z = Z0 + Math.floor(k / NX) * STEP
    const patch = noise(x / 0.22 + n2 + 31, z / 0.22 + n1 + 17) + 0.35 * noise(x / 0.07 + n1, z / 0.07 + n2)
    const up = smooth(VALLEY, 0.2, heights[k])
    const low = patch > 0.32 ? RUST : patch < -0.2 ? PALE : SAND
    const topC = patch > 0.32 ? SAND : PALE
    for (let m = 0; m < 3; m++) c[m] = low[m] + (topC[m] - low[m]) * up
    colors.set(c, k * 3)
  }

  // ---- fairness
  const total = NX * NZ
  let flat = 0
  let tops = 0
  let front = 0
  for (let k = 0; k < total; k++) {
    const h = heights[k]
    if (slopes[k] < FLAT) {
      if (h < VALLEY) flat++
      else if (h > 0.22) tops++
    }
    if (Z0 + Math.floor(k / NX) * STEP > FRONT) front = Math.max(front, h)
  }
  // a Cliff Drill standing on flat ground (its root is 2 cm up) sees veins within 0.15
  const reachable = veins.filter((v) => {
    const r = Math.ceil(0.15 / STEP)
    const ci = Math.round((v.x - X0) / STEP)
    const cj = Math.round((v.z - Z0) / STEP)
    for (let j = Math.max(1, cj - r); j <= Math.min(NZ - 2, cj + r); j++) {
      for (let i = Math.max(1, ci - r); i <= Math.min(NX - 2, ci + r); i++) {
        if (slopes[j * NX + i] >= FLAT) continue
        if (Math.hypot(X0 + i * STEP - v.x, H(i, j) + 0.021 - v.y, Z0 + j * STEP - v.z) <= 0.15) return true
      }
    }
    return false
  }).length
  const stats: MapStats = {
    flat: flat / total,
    tops: tops / total,
    front,
    ore: ores.length,
    gas: gas.length,
    veins: veins.length,
    reachable: veins.length ? reachable / veins.length : 0,
    clouds: clouds.length,
    highClouds: high,
    mesas: mesas.length,
    ledges: mesas.filter((m) => m.ledge).length,
    pillars: pillars.length,
  }
  const problems: string[] = []
  if (stats.flat < 0.45) problems.push("flat")
  if (stats.tops < 0.08 || stats.tops > 0.3) problems.push("tops")
  if (stats.ore < 20) problems.push("ore")
  if (stats.gas < 8) problems.push("gas")
  if (stats.veins < 6) problems.push("veins")
  if (stats.clouds < 5) problems.push("clouds")
  if (stats.highClouds < 2) problems.push("high clouds")
  if (stats.reachable < 0.7) problems.push("reach")
  if (stats.front >= VALLEY) problems.push("front")

  return {
    width: WIDTH,
    depth: DEPTH,
    // (Heightfield reads a plain list; the values are the float32 ones, as in WebXR)
    heightfield: {x0: X0, z0: Z0, step: STEP, nx: NX, nz: NZ, heights: Array.from(heights)},
    resources,
    colors,
    stats,
    problems,
    seed,
    tries: 1,
  }
}
