// Builds the sandbox terrain of a generated map (src/mapgen.js): one mesh for the ground and one
// for the side walls. The same triangles as tools/bake.js makes for the classic map.
import * as THREE from 'three';

export function buildTerrain(map, assets) {
  const { x0, z0, step, nx, nz, heights } = map.heightfield;
  const pos = new Float32Array(nx * nz * 3);
  for (let j = 0; j < nz; j++) {
    for (let i = 0; i < nx; i++) {
      const k = j * nx + i;
      pos[k * 3] = x0 + i * step;
      pos[k * 3 + 1] = heights[k];
      pos[k * 3 + 2] = z0 + j * step;
    }
  }
  const idx = new Uint16Array((nx - 1) * (nz - 1) * 6);
  let n = 0;
  for (let j = 0; j < nz - 1; j++) {
    for (let i = 0; i < nx - 1; i++) {
      const a = j * nx + i;
      // diagonal from (i+1, j) to (i, j+1), as Heightfield.at expects
      idx[n++] = a; idx[n++] = a + nx; idx[n++] = a + 1;
      idx[n++] = a + 1; idx[n++] = a + nx; idx[n++] = a + nx + 1;
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('color', new THREE.BufferAttribute(map.colors, 3));
  geo.setIndex(new THREE.BufferAttribute(idx, 1));
  geo.computeVertexNormals();
  const ground = new THREE.Mesh(geo, assets.material('Terrain'));
  ground.name = 'terrain_ground';

  // the sandbox's sides, from the terrain's edge down to y = 0, plus the bottom
  const wall = [];
  const X = (i) => x0 + i * step;
  const Z = (j) => z0 + j * step;
  const H = (i, j) => heights[j * nx + i];
  const side = (count, at) => {
    for (let e = 0; e < count - 1; e++) {
      const [ax, az, ah] = at(e);
      const [bx, bz, bh] = at(e + 1);
      wall.push(ax, ah, az, ax, 0, az, bx, bh, bz, bx, bh, bz, ax, 0, az, bx, 0, bz);
    }
  };
  side(nx, (i) => [X(i), Z(nz - 1), H(i, nz - 1)]); // near side (+z)
  side(nx, (e) => [X(nx - 1 - e), Z(0), H(nx - 1 - e, 0)]); // far side
  side(nz, (e) => [X(nx - 1), Z(nz - 1 - e), H(nx - 1, nz - 1 - e)]); // right
  side(nz, (j) => [X(0), Z(j), H(0, j)]); // left
  const [xa, xb, za, zb] = [X(0), X(nx - 1), Z(0), Z(nz - 1)];
  wall.push(xa, 0, za, xb, 0, za, xa, 0, zb, xb, 0, za, xb, 0, zb, xa, 0, zb);
  const wallGeo = new THREE.BufferGeometry();
  wallGeo.setAttribute('position', new THREE.Float32BufferAttribute(wall, 3));
  wallGeo.computeVertexNormals();
  const walls = new THREE.Mesh(wallGeo, assets.material('SandboxWall'));
  walls.name = 'terrain_walls';

  const group = new THREE.Group();
  group.name = 'terrain';
  group.add(ground, walls);
  return group;
}
