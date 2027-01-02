import { drawingsFor, houseDrawing, usualDrawing } from './house-catalog';
import type { HouseDrawing } from './house-catalog';
import type { HouseKind, HouseObject, HousePart } from './house3d.service';

export type HouseSize = [width: number, height: number, depth: number];

/** What to draw: a catalog drawing or primitives, such as those that the AI made from a scan. */
export type HouseLook = { drawing: HouseDrawing } | { parts: HousePart[] };

const plainSize = 0.45;

export function houseLook(item: HouseObject): HouseLook {
  const plain = item.drawing === 'other';
  // Some were saved with the name of a kind, which stands for its usual drawing.
  const drawing = houseDrawing(item.drawing) ?? (item.drawing && !plain ? usualDrawing(item.drawing as HouseKind) : undefined);
  if (drawing) return { drawing };
  if (item.parts?.length && !plain) return { parts: item.parts };
  const usual = plain ? undefined : usualDrawing(item.originalKind ?? item.kind);
  if (usual) return { drawing: usual };
  return { parts: [{ shape: item.shape, x: 0, y: 0, z: 0, width: item.width || plainSize, height: item.height || plainSize, depth: item.depth || plainSize }] };
}

/** Drawings to choose from for a kind, the default first. Other things are plain shapes by default. */
export function drawingsOf(kind: HouseKind): { id: string; nameKey: string }[] {
  const drawings = drawingsFor(kind).map(({ id, nameKey }) => ({ id, nameKey }));
  return kind === 'other' ? [{ id: 'other', nameKey: 'house3d.plainShape' }, ...drawings] : drawings;
}

/** Shows an object as another kind of item, with its original look or with a drawing from the catalog. */
export function changeKind(item: HouseObject, kind: HouseKind): void {
  if (kind === item.kind) return;
  if (item.drawing) {
    item.drawing = drawingsOf(kind)[0].id;
  } else {
    // What keeps its look also stays where it hangs or stands.
    item.elevation ??= houseElevation(item);
    if (!item.parts?.length) item.originalKind ??= item.kind;
  }
  item.kind = kind;
}

export function houseElevation({ elevation, kind }: HouseObject): number {
  return elevation ?? (kind === 'fan' || kind === 'bulb' ? 2.4 : kind === 'ac' ? 2 :
    kind === 'switch' || kind === 'outlet' || kind === 'window' ? 1.1 : 0);
}

function partsSize(parts: HousePart[]): HouseSize {
  const reach = (low: (part: HousePart) => number, high: (part: HousePart) => number) => Math.max(...parts.map(high)) - Math.min(...parts.map(low));
  return [reach((part) => part.x - part.width / 2, (part) => part.x + part.width / 2), reach((part) => part.y, (part) => part.y + part.height),
    reach((part) => part.z - part.depth / 2, (part) => part.z + part.depth / 2)];
}

/** In meters, before the object's own scale. */
export function unscaledSize(item: HouseObject): HouseSize {
  const look = houseLook(item);
  if ('parts' in look) return partsSize(look.parts);
  // A catalog drawing takes the room of the drawing it replaces.
  const own = item.parts?.length ? partsSize(item.parts) : undefined;
  const size = look.drawing;
  return [item.width || own?.[0] || size.width, item.height || own?.[1] || size.height, item.depth || own?.[2] || size.depth];
}

export function houseSize(item: HouseObject): HouseSize {
  const scale = item.scale ?? [1, 1, 1];
  return unscaledSize(item).map((value, axis) => value * scale[axis]) as HouseSize;
}

export const clampScale = (scale: readonly number[]) => scale.map((value) => Math.min(10, Math.max(0.1, Math.round(value * 1000) / 1000))) as HouseSize;
