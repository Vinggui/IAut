import type { HouseKind, HouseObject, HousePart } from './house3d.service';

/** A ready-made drawing of a common item, chosen in the editor or by the AI. */
export interface HouseDrawing {
  /** Saved with objects, so it must not change. */
  id: string;
  kind: HouseKind;
  nameKey: string;
  /** In meters, for objects without a size of their own. */
  size: HouseSize;
  /** At the size of the item, relative to its center and underside, with the front towards +z. */
  parts(item: HouseObject): HousePart[];
}

/** The first drawing of a kind is its default. Kinds without one have a built-in shape under the kind's own name. */
const houseCatalog: readonly HouseDrawing[] = [];

export type HouseSize = [width: number, height: number, depth: number];

/** Sizes of the built-in shapes. */
export const houseSizes: Record<HouseKind, HouseSize> = {
  lamp: [0.35, 1.1, 0.35], bulb: [0.15, 0.22, 0.15], 'garage-door': [2.5, 2.2, 0.15], ac: [0.9, 0.3, 0.2],
  outlet: [0.2, 0.25, 0.08], switch: [0.16, 0.2, 0.08], fan: [1, 0.2, 1],
  sofa: [1.8, 0.65, 0.8], bed: [1.5, 0.45, 2], table: [1.2, 0.65, 0.7], chair: [0.55, 0.75, 0.55],
  cabinet: [0.8, 1.1, 0.4], bookshelf: [0.8, 1.8, 0.35], plant: [0.45, 0.8, 0.45], window: [1.2, 0.9, 0.1],
  door: [0.9, 2, 0.1], other: [0.45, 0.45, 0.45],
};

/** What to draw: a catalog drawing, the object's own parts, or the built-in shape of a kind. */
export type HouseLook = { drawing: HouseDrawing } | { parts: HousePart[] } | { kind: HouseKind };

export function houseLook(item: HouseObject): HouseLook {
  const drawing = item.drawing && houseCatalog.find(({ id }) => id === item.drawing);
  if (drawing) return { drawing };
  if (item.drawing && item.drawing in houseSizes) return { kind: item.drawing as HouseKind };
  if (item.parts?.length) return { parts: item.parts };
  return { kind: item.originalKind ?? item.kind };
}

/** Drawings to choose from for a kind, the default first. */
export function drawingsOf(kind: HouseKind): { id: string; nameKey: string }[] {
  const drawings = houseCatalog.filter((drawing) => drawing.kind === kind);
  return drawings.length ? drawings.map(({ id, nameKey }) => ({ id, nameKey })) : [{ id: kind, nameKey: `house3d.kind_${kind}` }];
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
  const size: HouseSize = 'drawing' in look ? look.drawing.size : houseSizes[look.kind];
  return [item.width || own?.[0] || size[0], item.height || own?.[1] || size[1], item.depth || own?.[2] || size[2]];
}

export function houseSize(item: HouseObject): HouseSize {
  const scale = item.scale ?? [1, 1, 1];
  return unscaledSize(item).map((value, axis) => value * scale[axis]) as HouseSize;
}

export const clampScale = (scale: readonly number[]) => scale.map((value) => Math.min(10, Math.max(0.1, Math.round(value * 1000) / 1000))) as HouseSize;
