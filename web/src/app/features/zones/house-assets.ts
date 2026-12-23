import { HttpClient } from '@angular/common/http';
import { firstValueFrom } from 'rxjs';
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';

interface ModelInfo { name?: string; tags?: string[]; type?: number; }
interface Download { url: string; size: number; include?: Record<string, Download>; }
interface Files { gltf?: Record<string, { gltf?: Download }>; }

const maxFile = 20 * 1024 * 1024;
const maxModel = 35 * 1024 * 1024;

export class HouseAssets {
  private catalog?: Promise<Record<string, ModelInfo>>;

  constructor(private readonly http: HttpClient, private readonly signal: AbortSignal) {}

  async load(query: string): Promise<THREE.Object3D> {
    this.catalog ??= firstValueFrom(this.http.get<Record<string, ModelInfo>>('/api/v1/house3d/assets')).catch((error: unknown) => {
      this.catalog = undefined;
      throw error;
    });
    const catalog = await this.catalog;
    const words = query.toLowerCase().match(/[a-z0-9]+/g) ?? [];
    if (!words.length) throw new Error('No matching model');
    let bestId = '';
    let bestScore = Number.NEGATIVE_INFINITY;
    for (const [id, info] of Object.entries(catalog)) {
      if (!info || info.type !== 2 || !/^[a-zA-Z0-9_-]{1,80}$/.test(id)) continue;
      const name = (typeof info.name === 'string' ? info.name : id).toLowerCase();
      const terms: string[] = `${name} ${(Array.isArray(info.tags) ? info.tags : []).join(' ').toLowerCase()}`.match(/[a-z0-9]+/g) ?? [];
      if (!words.every((word) => terms.includes(word))) continue;
      const score = (name.includes(words.join(' ')) ? 100 : 0) - terms.length;
      if (score > bestScore) { bestScore = score; bestId = id; }
    }
    if (!bestId) throw new Error('No matching model');
    const files = await firstValueFrom(this.http.get<Files>(`/api/v1/house3d/assets/${encodeURIComponent(bestId)}`));
    const root = files.gltf?.['1k']?.gltf;
    if (!root || Object.keys(root.include ?? {}).length > 30) throw new Error('Model format unavailable');
    const entries = Object.entries(root.include ?? {});
    if ([root, ...entries.map(([, value]) => value)].some((value) =>
      !Number.isSafeInteger(value.size) || value.size < 0 || value.size > maxFile) ||
      root.size + entries.reduce((sum, [, value]) => sum + value.size, 0) > maxModel) throw new Error('Model too large');

    const urls = new Map<string, string>();
    const blobs: string[] = [];
    const base = 'https://iaut.invalid/';
    try {
      const data = await this.download(root.url);
      let total = data.byteLength;
      for (const [name, file] of entries) {
        const path = new URL(name, base);
        if (path.origin !== 'https://iaut.invalid' || path.search || path.hash) throw new Error('Invalid model resource');
        const bytes = await this.download(file.url);
        total += bytes.byteLength;
        if (total > maxModel) throw new Error('Model too large');
        const url = URL.createObjectURL(new Blob([bytes]));
        blobs.push(url);
        urls.set(path.href, url);
      }
      const manager = new THREE.LoadingManager();
      manager.setURLModifier((url) => {
        if (url.startsWith('data:') || url.startsWith('blob:')) return url;
        const mapped = urls.get(new URL(url, base).href);
        if (!mapped) throw new Error('Unknown model resource');
        return mapped;
      });
      return (await new GLTFLoader(manager).parseAsync(data, base)).scene;
    } finally {
      blobs.forEach((url) => URL.revokeObjectURL(url));
    }
  }

  private async download(value: string): Promise<ArrayBuffer> {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.hostname !== 'dl.polyhaven.org' || url.port ||
        !url.pathname.startsWith('/file/ph-assets/Models/') || url.username || url.password) throw new Error('Invalid model URL');
    const controller = new AbortController();
    const abort = () => controller.abort();
    const timer = setTimeout(abort, 20000);
    this.signal.addEventListener('abort', abort, { once: true });
    if (this.signal.aborted) abort();
    try {
      const response = await fetch(url.href, { cache: 'no-store', credentials: 'omit', referrerPolicy: 'no-referrer', redirect: 'error', signal: controller.signal });
      if (!response.ok || !response.body) throw new Error('Model download failed');
      const reader = response.body.getReader();
      const chunks: Uint8Array[] = [];
      let size = 0;
      try {
        while (true) {
          const { done, value: chunk } = await reader.read();
          if (done) break;
          size += chunk.byteLength;
          if (size > maxFile) throw new Error('Model too large');
          chunks.push(chunk);
        }
      } finally { await reader.cancel(); }
      const result = new Uint8Array(size);
      let offset = 0;
      for (const chunk of chunks) { result.set(chunk, offset); offset += chunk.byteLength; }
      return result.buffer;
    } finally {
      clearTimeout(timer);
      this.signal.removeEventListener('abort', abort);
    }
  }
}
