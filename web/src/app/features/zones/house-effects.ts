import type { Device, DeviceIO } from '../../core/models';
import type { HouseKind } from './house3d.service';

type DeviceType = 'fan' | 'climate' | 'light' | 'switch' | '';
export interface HouseDeviceState {
  type: DeviceType;
  on: boolean;
  hot: boolean;
  /** Empty for a device without a lock, and while its lock does not tell, such as when it is jammed. */
  lock: 'locked' | 'unlocked' | '';
  /** Only true when the device says so; an unknown door or cover counts as closed. */
  open: boolean;
  /** Name of a Material icon. */
  icon: string;
}
export interface HouseEffects {
  spin: boolean;
  air?: 'cold' | 'hot';
  green: boolean;
  glow: boolean;
  /** A garage door that is open. */
  raised: boolean;
  /** Any other door that is open. */
  swung: boolean;
  icon: string;
}

const icons: Record<string, DeviceType> = {
  air: 'fan', mode_fan: 'fan', toys_fan: 'fan',
  thermostat: 'climate', ac_unit: 'climate', mode_cool: 'climate', mode_heat: 'climate', heat_pump: 'climate',
  lightbulb: 'light', light: 'light', wb_incandescent: 'light', nightlight: 'light', floor_lamp: 'light', table_lamp: 'light',
  toggle_on: 'switch', toggle_off: 'switch', switch: 'switch',
};

const lockIcons = { locked: 'lock', unlocked: 'lock_open' };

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

const isLock = ({ domain, icon }: Device) => domain === 'lock' || ['lock', 'lock_open'].includes(icon ?? '');

function lockState(device: Device): HouseDeviceState['lock'] {
  const values = device.ios.filter((io) => io.type === 'text').map(text);
  const sensors = device.ios.filter((io) => means(io, 'unlocked'));
  // A lock that is "open" also holds its latch back; the door can still be closed.
  if (values.some((value) => (isLock(device) ? /^(unlocked|unlocking|open|opening)$/ : /^(unlocked|unlocking)$/).test(value)) || sensors.some(isOn)) return 'unlocked';
  return values.some((value) => /^(locked|locking)$/.test(value)) || sensors.some((io) => text(io)) ? 'locked' : '';
}

function isOpen(device: Device): boolean {
  const sensor = (io: DeviceIO) => isOn(io) && means(io, 'open');
  // What else a lock calls open is its latch, unless it is about the door itself.
  const ios = isLock(device) ? device.ios.filter((io) => !/^lock/.test(io.id) && /door|contact|opening/i.test(io.id)) : device.ios;
  const state = ios.map((io) => io.type === 'text' ? text(io) : '').find((value) => /^(open|opening|closing|closed)$/.test(value));
  if (state) return state !== 'closed';
  const position = ios.find((io) => /(^|_)position$/.test(io.id));
  if (position?.value) return Number(position.value) > 0;
  // A plain switch is often a push button for the motor and does not tell where the door is.
  return device.ios.some(sensor) || ios.some((io) => isOn(io) && io.type === 'toggle' && /(^|_)open$/.test(io.id));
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
    lock: device.online ? lockState(device) : '', open: device.online && isOpen(device), icon: device.icon || 'devices_other' };
  // A closed lock would claim more than is known.
  if (isLock(device)) state.icon = state.lock ? lockIcons[state.lock] : 'vpn_key';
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
    raised: kind === 'garage-door' && !!state?.open, swung: kind === 'door' && !!state?.open,
    icon: kind === 'door' && state?.lock ? lockIcons[state.lock] : state?.icon || 'devices_other' };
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
