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
