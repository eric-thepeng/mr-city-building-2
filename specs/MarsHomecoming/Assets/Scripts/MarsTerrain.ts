// MarsTerrain — rebuilds the baked terrain mesh for the WebXR look: flat-shaded faces and rock
// bands on the cliff walls. Port of `flatShading` + addRockStrata in webxr/src/assets.js, without
// a custom shader: each face gets its own normal, and a small lookup texture
// (Assets/Textures/terrain_strata.png, made by specs/tools/gen-strata.py) holds the bands.
//   texture U = how cliff-like the face is (0 = ground, 1 = wall)
//   texture V = height on the board
// Also builds the terrain of a generated map (MarsMapGen), as webxr/src/terrain.js does: the
// same grid triangles and side walls, then the same flat shading and bands as the baked one.
// Must not: hold game state.

import {GeneratedBoard} from "./MarsMapGen"

/** Height covered by the strata texture: 14 bands of 0.034 game units (see gen-strata.py). */
const STRATA_TOP = 0.034 * 14
/** Lookup texture width in pixels, to sample the middle of a column. */
const STRATA_W = 32
/** Ground colour under the lights (the WebXR hemisphere light gives it this cool grey). */
const GROUND_TINT = [0.46, 0.48, 0.55]

function smoothstep(a: number, b: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)))
  return t * t * (3 - 2 * t)
}

export function buildTerrainMesh(src: RenderMesh): RenderMesh {
  const p = src.getVertexDataForAttribute("position")
  const col = src.getVertexDataForAttribute("color")
  const idx = src.getIndexBuffer()
  const count = p.length / 3
  return flatTerrain(p, col, col.length ? Math.round(col.length / count) : 0, idx)
}

/** Flat-shaded terrain with rock bands from positions, colours (colSize per vertex, 0 = none) and triangles. */
function flatTerrain(p: ArrayLike<number>, col: ArrayLike<number>, colSize: number, idx: ArrayLike<number>): RenderMesh {

  const out: number[] = []
  const indices: number[] = []
  for (let f = 0; f + 2 < idx.length; f += 3) {
    const a = idx[f] * 3
    const b = idx[f + 1] * 3
    const c = idx[f + 2] * 3
    const ux = p[b] - p[a]
    const uy = p[b + 1] - p[a + 1]
    const uz = p[b + 2] - p[a + 2]
    const vx = p[c] - p[a]
    const vy = p[c + 1] - p[a + 1]
    const vz = p[c + 2] - p[a + 2]
    let nx = uy * vz - uz * vy
    let ny = uz * vx - ux * vz
    let nz = ux * vy - uy * vx
    const len = Math.sqrt(nx * nx + ny * ny + nz * nz) || 1
    nx /= len
    ny /= len
    nz /= len
    const cliff = smoothstep(0.45, 0.75, 1 - Math.abs(ny))
    const u = (cliff * (STRATA_W - 1) + 0.5) / STRATA_W
    for (const k of [idx[f], idx[f + 1], idx[f + 2]]) {
      const r = colSize ? col[k * colSize] : 1
      const g = colSize ? col[k * colSize + 1] : 1
      const bl = colSize ? col[k * colSize + 2] : 1
      const y = p[k * 3 + 1]
      out.push(p[k * 3], y, p[k * 3 + 2], nx, ny, nz, u, Math.min(0.999, Math.max(0.001, y / STRATA_TOP)))
      // walls take their colour from the bands; ground keeps its baked colour
      out.push(
        r * GROUND_TINT[0] * (1 - cliff) + cliff,
        g * GROUND_TINT[1] * (1 - cliff) + cliff,
        bl * GROUND_TINT[2] * (1 - cliff) + cliff,
        1,
      )
      indices.push(indices.length)
    }
  }

  const mb = new MeshBuilder([
    {name: "position", components: 3},
    {name: "normal", components: 3, normalized: true},
    {name: "texture0", components: 2},
    {name: "color", components: 4},
  ])
  mb.topology = MeshTopology.Triangles
  mb.indexType = MeshIndexType.UInt16
  mb.appendVerticesInterleaved(out)
  mb.appendIndices(indices)
  mb.updateMesh()
  return mb.getMesh()
}

/**
 * The terrain of a generated map under `parent`: the ground (Terrain material) and the sides down
 * to y = 0 plus the bottom (SandboxWall material). Port of buildTerrain in webxr/src/terrain.js.
 */
export function buildGeneratedTerrain(map: GeneratedBoard, parent: SceneObject, ground: Material, wall: Material): SceneObject {
  const {x0, z0, step, nx, nz, heights} = map.heightfield
  const pos: number[] = new Array(nx * nz * 3)
  for (let j = 0; j < nz; j++) {
    for (let i = 0; i < nx; i++) {
      const k = j * nx + i
      pos[k * 3] = x0 + i * step
      pos[k * 3 + 1] = heights[k]
      pos[k * 3 + 2] = z0 + j * step
    }
  }
  const idx: number[] = []
  for (let j = 0; j < nz - 1; j++) {
    for (let i = 0; i < nx - 1; i++) {
      const a = j * nx + i
      // diagonal from (i+1, j) to (i, j+1), as Heightfield.at expects
      idx.push(a, a + nx, a + 1, a + 1, a + nx, a + nx + 1)
    }
  }

  // the sandbox's sides, from the terrain's edge down to y = 0, plus the bottom
  const w: number[] = []
  const X = (i: number) => x0 + i * step
  const Z = (j: number) => z0 + j * step
  const H = (i: number, j: number) => heights[j * nx + i]
  const side = (count: number, at: (e: number) => number[]) => {
    for (let e = 0; e < count - 1; e++) {
      const [ax, az, ah] = at(e)
      const [bx, bz, bh] = at(e + 1)
      w.push(ax, ah, az, ax, 0, az, bx, bh, bz, bx, bh, bz, ax, 0, az, bx, 0, bz)
    }
  }
  side(nx, (i) => [X(i), Z(nz - 1), H(i, nz - 1)]) // near side (+z)
  side(nx, (e) => [X(nx - 1 - e), Z(0), H(nx - 1 - e, 0)]) // far side
  side(nz, (e) => [X(nx - 1), Z(nz - 1 - e), H(nx - 1, nz - 1 - e)]) // right
  side(nz, (j) => [X(0), Z(j), H(0, j)]) // left
  const xa = X(0)
  const xb = X(nx - 1)
  const za = Z(0)
  const zb = Z(nz - 1)
  w.push(xa, 0, za, xb, 0, za, xa, 0, zb, xb, 0, za, xb, 0, zb, xa, 0, zb)
  // (three.js computeVertexNormals on unindexed triangles: one normal per face)
  const wallVerts: number[] = []
  const wallIdx: number[] = []
  for (let f = 0; f < w.length; f += 9) {
    const ux = w[f + 3] - w[f]
    const uy = w[f + 4] - w[f + 1]
    const uz = w[f + 5] - w[f + 2]
    const vx = w[f + 6] - w[f]
    const vy = w[f + 7] - w[f + 1]
    const vz = w[f + 8] - w[f + 2]
    let nxv = uy * vz - uz * vy
    let nyv = uz * vx - ux * vz
    let nzv = ux * vy - uy * vx
    const len = Math.sqrt(nxv * nxv + nyv * nyv + nzv * nzv) || 1
    nxv /= len
    nyv /= len
    nzv /= len
    for (let v = 0; v < 3; v++) {
      wallVerts.push(w[f + v * 3], w[f + v * 3 + 1], w[f + v * 3 + 2], nxv, nyv, nzv)
      wallIdx.push(wallIdx.length)
    }
  }
  const wb = new MeshBuilder([
    {name: "position", components: 3},
    {name: "normal", components: 3, normalized: true},
  ])
  wb.topology = MeshTopology.Triangles
  wb.indexType = MeshIndexType.UInt16
  wb.appendVerticesInterleaved(wallVerts)
  wb.appendIndices(wallIdx)
  wb.updateMesh()

  const root = global.scene.createSceneObject("terrain")
  root.setParent(parent)
  root.layer = parent.layer
  const add = (name: string, mesh: RenderMesh, mat: Material) => {
    const o = global.scene.createSceneObject(name)
    o.setParent(root)
    o.layer = parent.layer
    const v = o.createComponent("Component.RenderMeshVisual") as RenderMeshVisual
    v.mesh = mesh
    v.mainMaterial = mat
  }
  add("terrain_ground", flatTerrain(pos, map.colors, 3, idx), ground)
  add("terrain_walls", wb.getMesh(), wall)
  return root
}
