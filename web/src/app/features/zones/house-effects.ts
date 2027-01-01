import type { Device, DeviceIO } from '../../core/models';
import type { HouseKind } from './house3d.service';

type DeviceType = 'fan' | 'climate' | 'light' | 'switch' | '';
export interface HouseDeviceState {
  type: DeviceType;
  on: boolean;
  hot: boolean;
  /** Only true when the device says so; an unknown lock or cover counts as locked and closed. */
  unlocked: boolean;
  open: boolean;
}
export interface HouseEffects { spin: boolean; air?: 'cold' | 'hot'; green: boolean; glow: boolean; translucent: boolean; raised: boolean; }

const icons: Record<string, DeviceType> = {
  air: 'fan', mode_fan: 'fan', toys_fan: 'fan',
  thermostat: 'climate', ac_unit: 'climate', mode_cool: 'climate', mode_heat: 'climate', heat_pump: 'climate',
  lightbulb: 'light', light: 'light', wb_incandescent: 'light', nightlight: 'light', floor_lamp: 'light', table_lamp: 'light',
  toggle_on: 'switch', toggle_off: 'switch', switch: 'switch',
};

const isOn = (io?: DeviceIO) => ['on', 'true', '1'].includes((io?.value ?? '').toLowerCase());
const text = (io?: DeviceIO) => (io?.value ?? '').trim().toLowerCase();

function deviceType({ domain, icon }: Device): DeviceType {
  // Drivers that know the kind of device say so; others only choose a fitting icon.
  return domain === 'fan' || domain === 'climate' || domain === 'light' || domain === 'switch' ? domain : icons[icon ?? ''] ?? '';
}

/** The control that chooses between heating, cooling and the like. */
export function climateMode(device: Device): DeviceIO | undefined {
  if (deviceType(device) !== 'climate') return undefined;
  return device.ios.find((io) => /(^|_)mode$/.test(io.id) && !/(^|_)(preset|fan|swing|horizontal)_mode$/.test(io.id));
}

function isUnlocked({ domain, icon, ios }: Device): boolean {
  const lock = domain === 'lock' || ['lock', 'lock_open'].includes(icon ?? '');
  return ios.some((io) => io.type === 'text' && (lock ? /^(unlocked|unlocking|open|opening)$/ : /^(unlocked|unlocking)$/).test(text(io)) ||
    isOn(io) && means(io, 'unlocked'));
}

function isOpen({ ios }: Device): boolean {
  const state = ios.map((io) => io.type === 'text' ? text(io) : '').find((value) => /^(open|opening|closing|closed)$/.test(value));
  if (state) return state !== 'closed';
  const position = ios.find((io) => /(^|_)position$/.test(io.id));
  if (position?.value) return Number(position.value) > 0;
  // A plain switch is often a push button for the motor and does not tell where the door is.
  return ios.some((io) => isOn(io) && (io.type === 'toggle' && /(^|_)open$/.test(io.id) || means(io, 'open')));
}

/** Contact sensors say in their name what "on" stands for. */
const means = (io: DeviceIO, meaning: string) => !!io.name?.endsWith(`(on = ${meaning})`);

/** What a device is doing, as far as the house shows it. */
export function houseDeviceState(device: Device): HouseDeviceState {
  const type = deviceType(device);
  const toggles = device.ios.filter((io) => io.type === 'toggle');
  // A device can have more switches, such as a child lock or a fan's oscillation.
  const power = toggles.find((io) => type && io.id.startsWith(`${type}_`)) ?? toggles[0];
  const state: HouseDeviceState = { type, on: device.online && isOn(power), hot: false,
    unlocked: device.online && isUnlocked(device), open: device.online && isOpen(device) };
  if (!device.online || power && !state.on) return state;

  const find = (pattern: RegExp) => device.ios.find((io) => pattern.test(io.id));
  const mode = text(climateMode(device));
  const action = text(find(/(^|_)(action|state)$/));
  if (type === 'climate') state.on ||= [mode, action].some((value) => value && !['off', 'unknown', 'unavailable'].includes(value)) && mode !== 'off' && action !== 'off';
  if (/^(heating|preheating|cooling)$/.test(action)) state.hot = action !== 'cooling';
  else if (/^(heat|heating)$/.test(mode)) state.hot = true;
  else if (/^(auto|heat_cool)$/.test(mode)) {
    const current = parseFloat(text(find(/(^|_)current_temperature$/)));
    const target = parseFloat(text(device.ios.find((io) => io.type === 'slider' && /(^|_)(temperature|target)$/.test(io.id))));
    state.hot = current < target;
  }
  return state;
}

/** How an object shows what its device is doing. The object tells more than the device: a lamp can hang on a smart plug. */
export function houseEffects(kind: HouseKind, state?: HouseDeviceState): HouseEffects {
  const effects: HouseEffects = { spin: false, green: false, glow: false,
    translucent: kind === 'door' && !!state?.unlocked, raised: kind === 'garage-door' && !!state?.open };
  if (!state?.on) return effects;
  const control = kind === 'switch' || kind === 'outlet';
  const is = (type: DeviceType, ...kinds: HouseKind[]) => kinds.includes(kind) ||
    state.type === type && !control && !['fan', 'ac', 'lamp', 'bulb'].includes(kind);
  // A light that hangs on a fan does not turn it.
  effects.spin = is('fan', 'fan') && state.type !== 'light';
  if (is('climate', 'ac')) effects.air = state.hot ? 'hot' : 'cold';
  effects.glow = is('light', 'lamp', 'bulb') || kind === 'fan' && state.type === 'light';
  effects.green = state.type === 'switch' || control && state.type !== 'climate';
  return effects;
}
