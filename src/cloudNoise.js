import { Data3DTexture, RGBAFormat, UnsignedByteType, RepeatWrapping, LinearFilter, LinearMipmapLinearFilter } from 'three'

// A 64³ RGBA8 volume replaces hundreds of per-fragment hash evaluations.
// The CPU field is periodic in every axis; hardware trilinear/mipmap filtering
// keeps its detail stable as ray step size and projected footprint change.
const volumes = new Map()
const clamp01 = x => Math.max(0, Math.min(1, x))
const fade = x => x * x * x * (x * (x * 6 - 15) + 10)
const mix = (a, b, t) => a + (b - a) * t
const wrap = (x, period) => ((x % period) + period) % period
function hash(x, y, z) {
  let n = Math.imul(x, 374761393) ^ Math.imul(y, 668265263) ^ Math.imul(z, 2147483647)
  n = Math.imul(n ^ n >>> 13, 1274126177)
  return (n ^ n >>> 16) >>> 0
}
function gradient(code, x, y, z) {
  const h = code & 15
  const u = h < 8 ? x : y
  const v = h < 4 ? y : h === 12 || h === 14 ? x : z
  return ((h & 1) ? -u : u) + ((h & 2) ? -v : v)
}
export function periodicPerlin(x, y, z, period) {
  const ix = Math.floor(x), iy = Math.floor(y), iz = Math.floor(z)
  const fx = x - ix, fy = y - iy, fz = z - iz
  const u = fade(fx), v = fade(fy), w = fade(fz)
  const g = (dx, dy, dz) => gradient(hash(wrap(ix + dx, period), wrap(iy + dy, period), wrap(iz + dz, period)), fx - dx, fy - dy, fz - dz)
  return mix(mix(mix(g(0, 0, 0), g(1, 0, 0), u), mix(g(0, 1, 0), g(1, 1, 0), u), v),
    mix(mix(g(0, 0, 1), g(1, 0, 1), u), mix(g(0, 1, 1), g(1, 1, 1), u), v), w) * 0.5 + 0.5
}
function fbm(x, y, z, frequency, octaves) {
  let value = 0, weight = 0.5, total = 0
  for (let i = 0; i < octaves; i++) {
    value += periodicPerlin(x * frequency, y * frequency, z * frequency, frequency) * weight
    total += weight
    frequency *= 2
    weight *= 0.5
  }
  return value / total
}
function worley(x, y, z, period) {
  x *= period; y *= period; z *= period
  const ix = Math.floor(x), iy = Math.floor(y), iz = Math.floor(z)
  let nearest = 4
  for (let dz = -1; dz <= 1; dz++) for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
    const code = hash(wrap(ix + dx, period), wrap(iy + dy, period), wrap(iz + dz, period))
    const px = ix + dx + (code & 1023) / 1024 - x
    const py = iy + dy + ((code >>> 10) & 1023) / 1024 - y
    const pz = iz + dz + ((code >>> 20) & 1023) / 1024 - z
    nearest = Math.min(nearest, px * px + py * py + pz * pz)
  }
  return clamp01(1 - Math.sqrt(nearest) / 1.1)
}
export function generateCloudNoiseData(size = 64) {
  if (!Number.isInteger(size) || size < 8 || size > 128 || (size & (size - 1))) throw new RangeError('Cloud noise size must be a power of two between 8 and 128')
  const data = new Uint8Array(size * size * size * 4)
  let offset = 0
  for (let z = 0; z < size; z++) for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    // Texel centres align with the GPU's periodic linear interpolation.
    const px = (x + 0.5) / size, py = (y + 0.5) / size, pz = (z + 0.5) / size
    const base = fbm(px, py, pz, 4, 4)
    data[offset++] = Math.round(clamp01(base * 0.75 + worley(px, py, pz, 4) * 0.25) * 255)
    data[offset++] = Math.round((worley(px, py, pz, 8) * 0.65 + worley(px, py, pz, 16) * 0.35) * 255)
    data[offset++] = Math.round(clamp01(0.5 + (fbm(px + 0.17, py + 0.29, pz + 0.43, 2, 3) - 0.5) * 2.1) * 255)
    data[offset++] = 255
  }
  return data
}
export function createCloudNoiseTexture(size = 64) {
  if (!volumes.has(size)) volumes.set(size, generateCloudNoiseData(size))
  const texture = new Data3DTexture(volumes.get(size), size, size, size)
  texture.name = 'Procedural Perlin-Worley cloud noise'
  texture.format = RGBAFormat
  texture.type = UnsignedByteType
  texture.wrapS = texture.wrapT = texture.wrapR = RepeatWrapping
  texture.minFilter = LinearMipmapLinearFilter
  texture.magFilter = LinearFilter
  texture.generateMipmaps = true
  texture.unpackAlignment = 1
  texture.needsUpdate = true
  return texture
}
