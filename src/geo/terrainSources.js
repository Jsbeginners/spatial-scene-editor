import * as THREE from 'three';
import { TILE_SIZE, decodeTerrarium, lonLatToTile, nearestTileX, tileRangeForRadius } from './geoMath.js';


function tileUrl(template, z, x, y) {
    const period = 2 ** z;
    return template.replace('{z}', z).replace('{x}', (x % period + period) % period).replace('{y}', y);
}

function loadImage(url, signal) {
    return new Promise((resolve, reject) => {
        const image = new Image();
        image.crossOrigin = 'anonymous';
        image.decoding = 'async';
        const finish = (callback, value) => {
            clearTimeout(timeout);
            signal?.removeEventListener('abort', abort);
            image.onload = image.onerror = null;
            callback(value);
        };
        const abort = () => {
            finish(reject, signal.reason);
            image.removeAttribute('src');
        };
        const timeout = setTimeout(() => {
            finish(reject, new Error('瓦片请求超时'));
            image.removeAttribute('src');
        }, 12000);
        image.onload = () => finish(resolve, image);
        image.onerror = () => finish(reject, new Error('瓦片加载失败'));
        if (signal?.aborted) abort();
        else {
            signal?.addEventListener('abort', abort, { once: true });
            image.src = url;
        }
    });
}

async function mapLimit(items, limit, worker) {
    const results = new Array(items.length);
    let cursor = 0;
    const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
        while (cursor < items.length) {
            const index = cursor++;
            results[index] = await worker(items[index], index);
        }
    });
    await Promise.all(runners);
    return results;
}

function expandRange(range) {
    const tiles = [];
    for (let y = range.minY; y <= range.maxY; y++) {
        for (let x = range.minX; x <= range.maxX; x++) tiles.push({ x, y, z: range.zoom });
    }
    return tiles;
}

export async function createImageryMosaic(anchor, radius, zoom, onProgress, { signal, source }) {
    const range = tileRangeForRadius(anchor, radius, zoom);
    const tiles = expandRange(range);
    const canvas = document.createElement('canvas');
    canvas.width = range.countX * TILE_SIZE;
    canvas.height = range.countY * TILE_SIZE;
    const context = canvas.getContext('2d', { alpha: false });
    let completed = 0;
    let failed = 0;

    await mapLimit(tiles, 8, async tile => {
        try {
            const image = await loadImage(tileUrl(source, tile.z, tile.x, tile.y), signal);
            context.drawImage(image, (tile.x - range.minX) * TILE_SIZE, (tile.y - range.minY) * TILE_SIZE);
        } catch (error) {
            if (signal?.aborted) throw error;
            failed++;
            const x = (tile.x - range.minX) * TILE_SIZE;
            const y = (tile.y - range.minY) * TILE_SIZE;
            context.fillStyle = '#343c37';
            context.fillRect(x, y, TILE_SIZE, TILE_SIZE);
            console.warn('[Terrain]', error.message);
        } finally {
            completed++;
            onProgress?.(completed / tiles.length);
        }
    });

    if (failed === tiles.length) throw new Error('卫星影像瓦片全部加载失败，请检查网络或数据源');
    const texture = new THREE.CanvasTexture(canvas);
    texture.name = 'Configured imagery mosaic';
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.wrapS = texture.wrapT = THREE.ClampToEdgeWrapping;
    texture.minFilter = THREE.LinearMipmapLinearFilter;
    texture.magFilter = THREE.LinearFilter;
    texture.generateMipmaps = true;
    texture.needsUpdate = true;
    return { texture, range, failed, tileCount: tiles.length };
}

export async function createElevationField(anchor, radius, zoom, onProgress, { signal, source }) {
    const range = tileRangeForRadius(anchor, radius, zoom);
    const tiles = expandRange(range);
    const cache = new Map();
    let completed = 0;
    let failed = 0;

    await mapLimit(tiles, 6, async tile => {
        try {
            const image = await loadImage(tileUrl(source, tile.z, tile.x, tile.y), signal);
            const canvas = document.createElement('canvas');
            canvas.width = TILE_SIZE;
            canvas.height = TILE_SIZE;
            const context = canvas.getContext('2d', { alpha: false });
            context.drawImage(image, 0, 0);
            const data = context.getImageData(0, 0, TILE_SIZE, TILE_SIZE).data;
            cache.set(`${tile.x}/${tile.y}`, data);
        } catch (error) {
            if (signal?.aborted) throw error;
            failed++;
            console.warn('[Terrain]', error.message);
        } finally {
            completed++;
            onProgress?.(completed / tiles.length);
        }
    });

    function readPixel(x, y) {
        const tileX = Math.floor(x / TILE_SIZE);
        const tileY = Math.floor(y / TILE_SIZE);
        const data = cache.get(`${tileX}/${tileY}`);
        if (!data) return null;
        const index = ((y - tileY * TILE_SIZE) * TILE_SIZE + x - tileX * TILE_SIZE) * 4;
        return decodeTerrarium(data[index], data[index + 1], data[index + 2]);
    }

    function sample(longitude, latitude) {
        const point = lonLatToTile(longitude, latitude, zoom);
        const px = nearestTileX(point.x, range.centerX, zoom) * TILE_SIZE - 0.5;
        const py = point.y * TILE_SIZE - 0.5;
        const x = Math.floor(px), y = Math.floor(py);
        const fx = px - x, fy = py - y;
        const values = [readPixel(x, y), readPixel(x + 1, y), readPixel(x, y + 1), readPixel(x + 1, y + 1)];
        const weights = [(1 - fx) * (1 - fy), fx * (1 - fy), (1 - fx) * fy, fx * fy];
        let height = 0, weight = 0;
        for (let i = 0; i < values.length; i++) {
            if (values[i] === null) continue;
            height += values[i] * weights[i];
            weight += weights[i];
        }
        return weight > 0 ? height / weight : null;
    }

    const anchorSample = sample(anchor.longitude, anchor.latitude);
    return { sample, anchorSample, anchorHeight: anchorSample ?? 0, failed, tileCount: tiles.length, degraded: failed === tiles.length };
}
