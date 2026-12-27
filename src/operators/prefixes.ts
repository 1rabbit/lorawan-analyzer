// The networks, by the prefix of their DevAddrs: those of the LoRa Alliance NetIDs, and the
// ones of config.toml and of the API, which come first.
import type { OperatorMapping } from '../types.js';
import TYPE_0 from './type0-netids.json';
import TYPE_3 from './type3-netids.json';
import TYPE_7 from './type7-netids.json';
import HELIUM from './helium-netids.json';

const BUILTIN: OperatorMapping[] = [TYPE_0, TYPE_3, TYPE_7, HELIUM].flat();
const CUSTOM_PRIORITY = 100;

export interface Prefix {
  prefix: number;
  mask: number;
}

interface OperatorPrefix extends Prefix {
  name: string;
  priority: number;
  color?: string;
}

// '26000000/7': the upper 7 bits of the DevAddr. Without a length, the whole address.
// Null when the text is not a prefix.
export function parsePrefix(text: string): Prefix | null {
  const match = /^([0-9a-f]{1,8})(?:\/(\d{1,2}))?$/i.exec(text.trim());
  const bits = Number(match?.[2] ?? 32);
  if (!match || bits > 32) return null;
  const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
  return { prefix: (parseInt(match[1], 16) & mask) >>> 0, mask };
}

export function matchesPrefix(devAddr: string, { prefix, mask }: Prefix): boolean {
  return (parseInt(devAddr, 16) & mask) >>> 0 === prefix;
}

let operators: OperatorPrefix[] = [];
let colors: Record<string, string> = {};

export function setOperators(custom: OperatorMapping[]): void {
  const read = (list: OperatorMapping[], defaultPriority: number): OperatorPrefix[] =>
    list.flatMap(({ prefix = [], name, priority = defaultPriority, color }) =>
      [prefix].flat().flatMap(text => {
        const parsed = parsePrefix(text);
        if (!parsed) console.warn(`Operator ${name}: "${text}" is not a DevAddr prefix, ignored`);
        return parsed ? [{ ...parsed, name, priority, color }] : [];
      }));

  // By priority, then the longest prefix first
  operators = [...read(BUILTIN, 0), ...read(custom, CUSTOM_PRIORITY)]
    .sort((a, b) => b.priority - a.priority || b.mask - a.mask);

  // From the lowest priority to the highest, then the entries that only give a color
  colors = {};
  const lowestFirst: Array<{ name: string; color?: string }> = [...operators].reverse();
  for (const { name, color } of lowestFirst.concat(custom)) {
    if (color) colors[name] = color;
  }
}

export function matchOperator(devAddr: string): string {
  return operators.find(operator => matchesPrefix(devAddr, operator))?.name ?? 'Unknown';
}

export function getOperatorColors(): Record<string, string> {
  return colors;
}
