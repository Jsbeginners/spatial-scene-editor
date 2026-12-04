import * as THREE from 'three';
import { enuToLonLat, lonLatToEnu, lonLatToTile, nearestTileX, tileRangeForRadius, TILE_SIZE } from './geo/geoMath.js';
import { createElevationField, createImageryMosaic } from './geo/terrainSources.js';

export const geoKey = ({ longitude, latitude, radius, zoom }) => [longitude, latitude, radius, zoom].join('/');
export function toLocal(anchor, location, groundHeight = 0) {
  const enu = lonLatToEnu(anchor, location.longitude, location.latitude, location.height);
  return new THREE.Vector3(enu.east, enu.up - groundHeight, -enu.north);
}
export function toGeographic(anchor, point, groundHeight = 0) {
  return enuToLonLat(anchor, point.x, -point.z, point.y + groundHeight);
}

function imageryUV(point, range) {
  const tile = lonLatToTile(point.longitude, point.latitude, range.zoom);
  return [
    (nearestTileX(tile.x, range.centerX, range.zoom) - range.minX) / range.countX,
    1 - (tile.y - range.minY) / range.countY,
  ];
}

function boundedZoom(anchor, radius, requested, maximumTiles) {
  for (let zoom = Math.round(requested); zoom >= 0; zoom--) {
    const range = tileRangeForRadius(anchor, radius, zoom);
    if (Math.max(range.countX, range.countY) <= maximumTiles) return zoom;
  }
  return 0;
}

export function terrainTriangle(radius, segments, x, z) {
  if (Math.abs(x) > radius || Math.abs(z) > radius) return null;
  const gx = (x + radius) / (2 * radius) * segments;
  const gz = (z + radius) / (2 * radius) * segments;
  const column = Math.min(segments - 1, Math.floor(gx));
  const row = Math.min(segments - 1, Math.floor(gz));
  const dx = gx - column, dz = gz - row;
  const a = row * (segments + 1) + column;
  const b = a + segments + 1;
  // Use the same diagonal as PlaneGeometry so the sampled height lies on the render mesh.
  return dx + dz <= 1
    ? { vertices: [a, b, a + 1], weights: [1 - dx - dz, dz, dx] }
    : { vertices: [b, b + 1, a + 1], weights: [1 - dx, dx + dz - 1, 1 - dz] };
}

function tileTemplate(input) {
  if (!input || !['{z}', '{x}', '{y}'].every(key => input.includes(key))) {
    throw new Error('请先配置影像和高程瓦片 URL 模板，详见 README');
  }
  const url = new URL(input, location.href);
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) {
    throw new Error('瓦片地址须使用 HTTP(S)，且不能内嵌账号密码');
  }
  return input;
}

export async function loadTerrain(settings, renderer, signal, onProgress) {
  const { radius } = settings;
  const imagerySource = tileTemplate(import.meta.env?.VITE_IMAGERY_URL);
  const elevationSource = tileTemplate(import.meta.env?.VITE_ELEVATION_URL);
  const zoom = boundedZoom(settings, radius, settings.zoom, Math.min(8, Math.floor(renderer.capabilities.maxTextureSize / TILE_SIZE)));
  const elevationZoom = boundedZoom(settings, radius + 30, Math.min(14, zoom), 8);
  const progress = [0, 0];
  const report = index => fraction => {
    progress[index] = fraction;
    onProgress(Math.round((progress[0] * .65 + progress[1] * .35) * 100));
  };
  const [imageResult, elevationResult] = await Promise.allSettled([
    createImageryMosaic(settings, radius, zoom, report(0), { signal, source: imagerySource }),
    createElevationField(settings, radius + 30, elevationZoom, report(1), { signal, source: elevationSource }),
  ]);
  if (signal.aborted || imageResult.status === 'rejected' || elevationResult.status === 'rejected' || elevationResult.value.anchorSample === null) {
    imageResult.value?.texture.dispose();
    if (signal.aborted) throw signal.reason;
    throw imageResult.reason || elevationResult.reason || new Error('锚点高程不可用，请重试或调整场景锚点');
  }
  const image = imageResult.value;
  const elevation = elevationResult.value;
  image.texture.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());
  const segments = 128;
  const geometry = new THREE.PlaneGeometry(radius * 2, radius * 2, segments, segments).rotateX(-Math.PI / 2);
  const position = geometry.attributes.position;
  const uv = geometry.attributes.uv;
  const heights = new Float32Array(position.count);
  let gaps = 0;
  for (let i = 0; i < position.count; i++) {
    const point = enuToLonLat(settings, position.getX(i), -position.getZ(i));
    const sample = elevation.sample(point.longitude, point.latitude);
    if (sample === null) gaps++;
    heights[i] = (sample ?? elevation.anchorHeight) - elevation.anchorHeight;
    uv.setXY(i, ...imageryUV(point, image.range));
  }
  const material = new THREE.MeshStandardMaterial({ map: image.texture, roughness: 1, metalness: 0 });
  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = '卫星影像地形';
  mesh.receiveShadow = true;
  const context = image.texture.image.getContext('2d');
  const sampleCanvas = document.createElement('canvas');
  sampleCanvas.width = sampleCanvas.height = 64;
  const sampleContext = sampleCanvas.getContext('2d', { willReadFrequently: true });
  sampleContext.drawImage(context.canvas, 0, 0, 64, 64);
  const pixels = sampleContext.getImageData(0, 0, 64, 64).data;
  let exaggeration = NaN;
  function setExaggeration(value) {
    if (value === exaggeration) return;
    exaggeration = value;
    for (let i = 0; i < position.count; i++) position.setY(i, heights[i] * exaggeration);
    position.needsUpdate = true;
    geometry.computeVertexNormals();
    geometry.computeBoundingBox();
    geometry.computeBoundingSphere();
  }
  setExaggeration(settings.exaggeration);
  return {
    mesh, zoom, elevationZoom, anchorHeight: elevation.anchorHeight,
    missing: image.failed + elevation.failed, gaps,
    setExaggeration,
    elevationAt: elevation.sample,
    surfaceAt(x, z) {
      const triangle = terrainTriangle(radius, segments, x, z);
      if (!triangle) return null;
      const point = enuToLonLat(settings, x, -z);
      if (elevation.sample(point.longitude, point.latitude) === null) return null;
      const normal = new THREE.Vector3();
      const attribute = geometry.attributes.normal;
      let height = 0;
      triangle.vertices.forEach((index, i) => {
        const weight = triangle.weights[i];
        height += position.getY(index) * weight;
        normal.addScaledVector(new THREE.Vector3().fromBufferAttribute(attribute, index), weight);
      });
      return { height, normal: normal.normalize() };
    },
    colorAt(x, z) {
      if (Math.abs(x) > radius || Math.abs(z) > radius) return null;
      const point = enuToLonLat(settings, x, -z);
      const [u, v] = imageryUV(point, image.range);
      const ix = THREE.MathUtils.clamp(Math.floor(u * 64), 0, 63);
      const iy = THREE.MathUtils.clamp(Math.floor((1 - v) * 64), 0, 63);
      const offset = (iy * 64 + ix) * 4;
      return new THREE.Color().setRGB(pixels[offset] / 255, pixels[offset + 1] / 255, pixels[offset + 2] / 255, THREE.SRGBColorSpace);
    },
    dispose() { mesh.removeFromParent(); geometry.dispose(); material.dispose(); image.texture.dispose(); },
  };
}
