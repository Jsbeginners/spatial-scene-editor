// WGS84 / Web Mercator / 局部 ENU 的纯数学工具。
// 这一层不依赖 Three.js，可以在 node --test 下直接验证。

export const TILE_SIZE = 256;
export const MAX_MERCATOR_LAT = 85.0511287798066;
export const EARTH_RADIUS_M = 6378137;
const DEG = Math.PI / 180;
const RAD = 180 / Math.PI;

export function clamp(value, min, max) {
    return Math.min(max, Math.max(min, value));
}

export function normalizeLongitude(longitude) {
    const value = Number(longitude);
    if (!Number.isFinite(value)) return 0;
    return ((value + 180) % 360 + 360) % 360 - 180;
}

export function normalizeLatitude(latitude) {
    const value = Number(latitude);
    if (!Number.isFinite(value)) return 0;
    return clamp(value, -MAX_MERCATOR_LAT, MAX_MERCATOR_LAT);
}

/** 经纬度 -> Web Mercator 浮点瓦片坐标，瓦片左上角为 (0,0)。 */
export function lonLatToTile(longitude, latitude, zoom) {
    const z = clamp(Math.round(Number(zoom) || 0), 0, 24);
    const scale = 2 ** z;
    const lon = normalizeLongitude(longitude);
    const lat = normalizeLatitude(latitude) * DEG;
    const x = (lon + 180) / 360 * scale;
    const y = (1 - Math.asinh(Math.tan(lat)) / Math.PI) / 2 * scale;
    return { x, y, zoom: z };
}

/** Web Mercator 浮点瓦片坐标 -> 经纬度。 */
export function tileToLonLat(x, y, zoom) {
    const z = clamp(Math.round(Number(zoom) || 0), 0, 24);
    const scale = 2 ** z;
    const lon = Number(x) / scale * 360 - 180;
    const lat = Math.atan(Math.sinh(Math.PI * (1 - 2 * Number(y) / scale))) * RAD;
    return { longitude: lon, latitude: lat };
}

/** WGS84 椭球 -> ECEF 米制坐标。 */
export function lonLatHeightToEcef(longitude, latitude, height = 0) {
    const lon = Number(longitude) * DEG;
    const lat = Number(latitude) * DEG;
    const a = 6378137;
    const e2 = 6.6943799901413165e-3;
    const sinLat = Math.sin(lat);
    const cosLat = Math.cos(lat);
    const n = a / Math.sqrt(1 - e2 * sinLat * sinLat);
    return {
        x: (n + Number(height || 0)) * cosLat * Math.cos(lon),
        y: (n + Number(height || 0)) * cosLat * Math.sin(lon),
        z: (n * (1 - e2) + Number(height || 0)) * sinLat,
    };
}

/** ECEF -> WGS84 经纬度与椭球高。 */
export function ecefToLonLatHeight(point) {
    const x = Number(point?.x) || 0;
    const y = Number(point?.y) || 0;
    const z = Number(point?.z) || 0;
    const a = 6378137;
    const e2 = 6.6943799901413165e-3;
    const p = Math.hypot(x, y);
    const lon = Math.atan2(y, x);
    let lat = Math.atan2(z, p * (1 - e2));
    let height = 0;
    for (let i = 0; i < 8; i++) {
        const sinLat = Math.sin(lat);
        const n = a / Math.sqrt(1 - e2 * sinLat * sinLat);
        height = p / Math.cos(lat) - n;
        const next = Math.atan2(z, p * (1 - e2 * n / (n + height)));
        if (Math.abs(next - lat) < 1e-12) { lat = next; break; }
        lat = next;
    }
    const sinLat = Math.sin(lat);
    const n = a / Math.sqrt(1 - e2 * sinLat * sinLat);
    height = p / Math.cos(lat) - n;
    return { longitude: lon * RAD, latitude: lat * RAD, height };
}

/**
 * 以锚点为中心的局部 ENU：x 向东、z 向北、y 向上。
 * 返回米制坐标对应的 WGS84 经纬度。
 */
export function enuToLonLat(anchor, east, north, up = 0) {
    const origin = lonLatHeightToEcef(anchor.longitude, anchor.latitude, 0);
    const lon = anchor.longitude * DEG;
    const lat = anchor.latitude * DEG;
    const eastAxis = { x: -Math.sin(lon), y: Math.cos(lon), z: 0 };
    const northAxis = { x: -Math.sin(lat) * Math.cos(lon), y: -Math.sin(lat) * Math.sin(lon), z: Math.cos(lat) };
    const upAxis = { x: Math.cos(lat) * Math.cos(lon), y: Math.cos(lat) * Math.sin(lon), z: Math.sin(lat) };
    const e = Number(east) || 0;
    const n = Number(north) || 0;
    const u = Number(up) || 0;
    return ecefToLonLatHeight({
        x: origin.x + eastAxis.x * e + northAxis.x * n + upAxis.x * u,
        y: origin.y + eastAxis.y * e + northAxis.y * n + upAxis.y * u,
        z: origin.z + eastAxis.z * e + northAxis.z * n + upAxis.z * u,
    });
}

/** 经纬度 -> 相对锚点的局部 ENU 米制坐标。 */
export function lonLatToEnu(anchor, longitude, latitude, height = 0) {
    const origin = lonLatHeightToEcef(anchor.longitude, anchor.latitude, 0);
    const target = lonLatHeightToEcef(longitude, latitude, height);
    const dx = target.x - origin.x;
    const dy = target.y - origin.y;
    const dz = target.z - origin.z;
    const lon = anchor.longitude * DEG;
    const lat = anchor.latitude * DEG;
    const eastAxis = { x: -Math.sin(lon), y: Math.cos(lon), z: 0 };
    const northAxis = { x: -Math.sin(lat) * Math.cos(lon), y: -Math.sin(lat) * Math.sin(lon), z: Math.cos(lat) };
    const upAxis = { x: Math.cos(lat) * Math.cos(lon), y: Math.cos(lat) * Math.sin(lon), z: Math.sin(lat) };
    return {
        east: dx * eastAxis.x + dy * eastAxis.y + dz * eastAxis.z,
        north: dx * northAxis.x + dy * northAxis.y + dz * northAxis.z,
        up: dx * upAxis.x + dy * upAxis.y + dz * upAxis.z,
    };
}

export function nearestTileX(x, centerX, zoom) {
    const period = 2 ** zoom;
    return x + Math.round((centerX - x) / period) * period;
}

/** 覆盖圆形地台的瓦片范围（含边界瓦片）。 */
export function tileRangeForRadius(anchor, radius, zoom) {
    const center = lonLatToTile(anchor.longitude, anchor.latitude, zoom);
    const r = Math.max(1, Number(radius) || 1);
    const corners = [
        enuToLonLat(anchor, r, r),
        enuToLonLat(anchor, r, -r),
        enuToLonLat(anchor, -r, r),
        enuToLonLat(anchor, -r, -r),
    ].map(point => lonLatToTile(point.longitude, point.latitude, zoom));
    const xs = corners.map(point => nearestTileX(point.x, center.x, zoom));
    const minX = Math.floor(Math.min(center.x, ...xs));
    const maxX = Math.floor(Math.max(center.x, ...xs));
    const minY = Math.max(0, Math.floor(Math.min(center.y, ...corners.map(p => p.y))));
    const maxY = Math.min(2 ** zoom - 1, Math.floor(Math.max(center.y, ...corners.map(p => p.y))));
    return { minX, maxX, minY, maxY, zoom, centerX: center.x, countX: maxX - minX + 1, countY: maxY - minY + 1 };
}

/** Terrarium PNG 的 RGB 高程编码：米。 */
export function decodeTerrarium(r, g, b) {
    return (Number(r) * 65536 + Number(g) * 256 + Number(b)) / 256 - 32768;
}

/** 双线性采样一维高度网格。坐标均为 0..size-1。 */
