import type { HouseLayout, HouseObject, HouseRoom, HouseScanRef } from './house3d.service';

export type HouseWall = 'north' | 'south' | 'west' | 'east';
export interface HousePlacement { x: number; z: number; rotation: number; }
/** Positions run along the wall: X for north and south walls, Z for west and east walls. */
export interface HouseConnection {
  roomId: string; wall: HouseWall; at: number;
  newRoomId: string; newWall: HouseWall; newAt: number;
  confidence?: number; reason?: string;
}

export const houseWalls: HouseWall[] = ['north', 'south', 'west', 'east'];
const normals: Record<HouseWall, [number, number]> = { north: [0, -1], south: [0, 1], west: [-1, 0], east: [1, 0] };
const wallThickness = 0.1;
const round = (value: number) => Math.round(value * 1000) / 1000;

/** Rotate a floor position counterclockwise as seen from above, like the 3D scene does. */
function turn(x: number, z: number, degrees: number): [number, number] {
  const quarter = ((degrees / 90) % 4 + 4) % 4;
  return quarter === 1 ? [z, -x] : quarter === 2 ? [-x, -z] : quarter === 3 ? [-z, x] : [x, z];
}

export function turnWall(wall: HouseWall, degrees: number): HouseWall {
  const [x, z] = turn(...normals[wall], degrees);
  return houseWalls.find((other) => Math.abs(normals[other][0] - x) + Math.abs(normals[other][1] - z) === 0) ?? wall;
}

function turnRoom(room: HouseRoom, degrees: number): HouseRoom {
  const swap = degrees % 180 !== 0;
  const [x, z] = turn(room.x, room.z, degrees);
  return {
    ...room, x, z, width: swap ? room.depth : room.width, depth: swap ? room.width : room.depth,
    objects: room.objects.map((item): HouseObject => {
      const [ox, oz] = turn(item.x, item.z, degrees);
      return { ...item, x: round(ox), z: round(oz), rotation: (item.rotation + degrees) % 360 };
    }),
  };
}

export function placeRoom(room: HouseRoom, placement: HousePlacement): HouseRoom {
  const turned = turnRoom(room, placement.rotation);
  return { ...turned, x: round(turned.x + placement.x), z: round(turned.z + placement.z) };
}

/** The inverse of placeRoom: back to the scan's own coordinates. */
export function unplaceRoom(room: HouseRoom, placement: HousePlacement): HouseRoom {
  return turnRoom({ ...room, x: round(room.x - placement.x), z: round(room.z - placement.z) }, (360 - placement.rotation) % 360);
}

export function scanRooms(layout: HouseLayout, scan: HouseScanRef): HouseRoom[] {
  return layout.rooms.filter((room) => room.scanId === scan.id).map((room) => unplaceRoom(room, scan));
}

/** Replace the rooms of one scan, keeping IDs and new zone names distinct from the rest of the house. */
export function withScanRooms(layout: HouseLayout, scan: HouseScanRef, rooms: HouseRoom[]): HouseLayout {
  const rest = layout.rooms.filter((room) => room.scanId !== scan.id);
  const ids = new Set(rest.flatMap((room) => [room.id, ...room.objects.map((item) => item.id)]));
  const names = new Set(rest.map((room) => room.name.toLowerCase()));
  const unique = (value: string, used: Set<string>, separator: string, key = (text: string) => text) => {
    let result = value;
    for (let i = 2; used.has(key(result)); i++) result = `${value}${separator}${i}`;
    used.add(key(result));
    return result;
  };
  const placed = rooms.map((room) => ({
    ...placeRoom(room, scan), scanId: scan.id, id: unique(room.id, ids, '-'),
    name: unique(room.name.slice(0, 56), names, ' ', (text) => text.toLowerCase()),
    objects: placeRoom(room, scan).objects.map((item) => ({ ...item, id: unique(item.id, ids, '-') })),
  }));
  return { ...layout, rooms: [...rest, ...placed], scans: (layout.scans ?? []).map((entry) => entry.id === scan.id ? scan : entry) };
}

export function moveScan(layout: HouseLayout, scan: HouseScanRef, placement: HousePlacement, aside = false): HouseLayout {
  const local = new Map(scanRooms(layout, scan).map((room) => [room.id, room]));
  const { aside: _, ...rest } = scan;
  const moved: HouseScanRef = { ...rest, x: round(placement.x), z: round(placement.z), rotation: ((placement.rotation % 360) + 360) % 360, ...(aside ? { aside } : {}) };
  return {
    ...layout, scans: (layout.scans ?? []).map((entry) => entry.id === scan.id ? moved : entry),
    rooms: layout.rooms.map((room) => local.has(room.id) ? placeRoom(local.get(room.id)!, moved) : room),
  };
}

/** Where a wall is joined: its door if it has one, otherwise its middle. */
export function wallPosition(room: HouseRoom, wall: HouseWall): number {
  const alongX = wall === 'north' || wall === 'south';
  const [nx, nz] = normals[wall];
  const door = room.objects.find((item) => item.kind === 'door' &&
    (alongX ? room.depth / 2 - item.z * nz : room.width / 2 - item.x * nx) < 0.5);
  return round(alongX ? room.x + (door?.x ?? 0) : room.z + (door?.z ?? 0));
}

/** The placement that puts the new wall against the existing one with both positions meeting. */
export function connectScan(existing: HouseRoom, added: HouseRoom, connection: HouseConnection): HousePlacement {
  const [nx, nz] = normals[connection.wall];
  const [ax, az] = normals[connection.newWall];
  const rotation = [0, 90, 180, 270].find((degrees) => {
    const [x, z] = turn(ax, az, degrees);
    return Math.abs(x + nx) + Math.abs(z + nz) === 0;
  }) ?? 0;
  const point = (room: HouseRoom, wall: HouseWall, at: number): [number, number] => {
    const [x, z] = normals[wall];
    return x ? [room.x + x * room.width / 2, at] : [at, room.z + z * room.depth / 2];
  };
  const [targetX, targetZ] = point(existing, connection.wall, connection.at);
  const [x, z] = turn(...point(added, connection.newWall, connection.newAt), rotation);
  return { x: round(targetX + nx * wallThickness - x), z: round(targetZ + nz * wallThickness - z), rotation };
}

export function asidePlacement(layout: HouseLayout, scan: HouseScanRef, rooms: HouseRoom[]): HousePlacement {
  const others = layout.rooms.filter((room) => room.scanId !== scan.id);
  if (!others.length || !rooms.length) return { x: 0, z: 0, rotation: 0 };
  const edge = Math.max(...others.map((room) => room.x + room.width / 2));
  const top = Math.min(...others.map((room) => room.z - room.depth / 2));
  return {
    x: round(edge + 1.5 - Math.min(...rooms.map((room) => room.x - room.width / 2))),
    z: round(top - Math.min(...rooms.map((room) => room.z - room.depth / 2))), rotation: 0,
  };
}

/** Existing rooms that a scan's rooms would cover. */
export function overlappingRooms(layout: HouseLayout, scanId: string): string[] {
  const own = layout.rooms.filter((room) => room.scanId === scanId);
  return layout.rooms.filter((room) => room.scanId !== scanId && own.some((other) =>
    (room.width + other.width) / 2 - Math.abs(room.x - other.x) > 0.15 &&
    (room.depth + other.depth) / 2 - Math.abs(room.z - other.z) > 0.15)).map((room) => room.name);
}

/** A room name from an upload such as "living_room-scan.glb"; empty when the name says nothing. */
export function roomNameFromFile(file: string): string {
  const words = file.replace(/\.[^.]+$/, '').replace(/([a-z])([A-Z])/g, '$1 $2').split(/[^\p{L}]+/u).filter(Boolean);
  const noise = /^(scaniverse|polycam|roomplan|quest|meta|lidar|iphone|android|scan|scans|scanned|scanner|mesh|model|export|exported|refined|refine|textured|texture|untitled|copy|final|new|file|test|glb|gltf|fbx|obj|house|home|casa|comodo|cômodo|escaneamento|am|pm|at|de|v)$/i;
  const useful = words.filter((word) => !noise.test(word));
  if (!useful.some((word) => word.length > 2 && !/^room$/i.test(word))) return '';
  const name = useful.join(' ').toLowerCase().slice(0, 56);
  return name[0].toUpperCase() + name.slice(1);
}
