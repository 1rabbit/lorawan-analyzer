import { readFileSync, existsSync } from 'fs';
import toml from 'toml';
import type { Config } from './types.js';

const DEFAULTS: Config = {
  mqtt: {
    server: 'tcp://172.17.0.1:1883',
    username: '',
    password: '',
    topic: '#',
    format: 'protobuf',
  },
  mqtt_servers: [],
  postgres: {
    url: 'postgres://lorawan:lorawan@postgres:5432/lorawan',
  },
  api: {
    bind: '0.0.0.0:3000',
  },
  operators: [],
  hide_rules: [],
};

export function loadConfig(configPath: string): Config {
  if (!existsSync(configPath)) {
    console.warn(`Config file not found at ${configPath}, using defaults`);
    return DEFAULTS;
  }

  const parsed = toml.parse(readFileSync(configPath, 'utf-8')) as Partial<Config>;
  return {
    ...DEFAULTS,
    ...parsed,
    mqtt: { ...DEFAULTS.mqtt, ...parsed.mqtt },
    mqtt_servers: (parsed.mqtt_servers ?? []).map(server => ({ ...DEFAULTS.mqtt, ...server })),
    postgres: { ...DEFAULTS.postgres, ...parsed.postgres },
    api: { ...DEFAULTS.api, ...parsed.api },
  };
}
