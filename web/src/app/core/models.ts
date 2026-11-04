export type Role = 'admin' | 'user' | 'guest';
export type Level = 'read' | 'control';

export interface User {
  id: string;
  name: string;
  displayName: string;
  role: Role;
  disabled: boolean;
  createdAt: string;
}

export interface Grant {
  scope: 'zone' | 'device';
  scopeId: string;
  level: Level;
}

export interface Zone {
  id: string;
  name: string;
}

export interface DriverInfo {
  id: string;
  state: string;
  restarts: number;
  lastError?: string;
  name?: string;
  version?: string;
  publisher?: string;
}

export interface LoginResponse {
  token: string;
  user: User;
}

export interface DeviceIO {
  id: string;
  name?: string;
  type: 'text' | 'int' | 'double' | 'button' | 'toggle' | 'slider' | 'color' | 'image' | 'stream' | string;
  value?: string;
  /** For sliders: [min, max] (and optionally step). */
  ranges?: string[];
  writable: boolean;
}

export interface Device {
  key: string;
  driverId: string;
  id: string;
  name: string;
  icon?: string;
  online: boolean;
  zoneId?: string;
  canControl: boolean;
  ios: DeviceIO[];
}
