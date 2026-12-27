// The maker of a device, by its JoinEUI
import DEVICE_PREFIXES from './device-prefixes.json';

// Eight printable characters: a name somebody chose, not an assigned EUI
const PRINTABLE = /^([2-6][0-9A-F]|7[0-9A-E]){8}$/;

export function matchOperatorForJoinEui(joinEui: string): string {
  return DEVICE_PREFIXES.find(({ prefix }) => joinEui.startsWith(prefix))?.operator
    ?? (PRINTABLE.test(joinEui) ? 'Private' : 'Unknown');
}
