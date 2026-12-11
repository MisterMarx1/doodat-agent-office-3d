/**
 * Deterministic visual identity for a character, derived from its agent key:
 * skin tone, hair style & color, pants, accessory. The shirt uses the agent color.
 */
import { hashString, mulberry32 } from '../util/random.ts';

export type HairStyle = 'short' | 'bun' | 'beanie' | 'cap' | 'curly' | 'long' | 'bald';
export type Accessory = 'none' | 'headset' | 'glasses';

export interface Look {
  skin: string;
  hair: HairStyle;
  hairColor: string;
  /** Hat color for beanie/cap. */
  hatColor: string;
  pants: string;
  shoes: string;
  accessory: Accessory;
  /** Slight per-character height variation. */
  height: number;
}

const SKINS = ['#f6d3b3', '#eab894', '#d39a6f', '#b07650', '#8a5a3b', '#f3c9a5', '#c58a63'];
const HAIR_COLORS = ['#2b2220', '#4a2f20', '#7a4a2a', '#b06a3b', '#d9b26a', '#1f1f2e', '#9ea3a8', '#c2563f'];
const HAIRS: HairStyle[] = ['short', 'bun', 'beanie', 'cap', 'curly', 'long', 'short', 'bald'];
const HATS = ['#3b403c', '#c7714d', '#4e7f78', '#dba744', '#5f7d64'];
const PANTS = ['#2f3a4a', '#3a3f3b', '#4a3f35', '#283238', '#5a4b3c', '#3d4a5c'];
const SHOES = ['#1d201e', '#f2f1ec', '#5f3f2b', '#2b2f2c'];
const ACCESSORIES: Accessory[] = ['headset', 'none', 'glasses', 'headset', 'none', 'glasses', 'none'];

export function lookFor(key: string): Look {
  // Stable looks for leadership + C-suite (readable in the office).
  if (key.includes('pool-ceo')) {
    return {
      skin: '#eab894',
      hair: 'short',
      hairColor: '#2b2220',
      hatColor: '#3b403c',
      pants: '#2f3a4a',
      shoes: '#1d201e',
      accessory: 'glasses',
      height: 1.02,
    };
  }
  if (key.includes('pool-cos') || key.includes('cos-standby')) {
    return {
      skin: '#f6d3b3',
      // Standbys wear numbered ball caps instead of CoS bun/headset.
      hair: key.includes('cos-standby') ? 'bald' : 'bun',
      hairColor: '#4a2f20',
      hatColor: '#5f7d64',
      pants: '#3a3f3b',
      shoes: '#1d201e',
      accessory: key.includes('cos-standby') ? 'none' : 'headset',
      height: 1.0,
    };
  }
  if (key.includes('pool-cfo')) {
    return { skin: '#d39a6f', hair: 'cap', hairColor: '#2b2220', hatColor: '#3b403c', pants: '#2f3a4a', shoes: '#1d201e', accessory: 'glasses', height: 0.99 };
  }
  if (key.includes('pool-coo')) {
    return { skin: '#eab894', hair: 'short', hairColor: '#1f1f2e', hatColor: '#4e7f78', pants: '#283238', shoes: '#5f3f2b', accessory: 'headset', height: 1.01 };
  }
  if (key.includes('pool-cto')) {
    return { skin: '#c58a63', hair: 'beanie', hairColor: '#2b2220', hatColor: '#4e7f78', pants: '#3d4a5c', shoes: '#1d201e', accessory: 'none', height: 1.0 };
  }
  if (key.includes('pool-cio')) {
    return { skin: '#f3c9a5', hair: 'long', hairColor: '#7a4a2a', hatColor: '#dba744', pants: '#5a4b3c', shoes: '#f2f1ec', accessory: 'glasses', height: 0.98 };
  }
  if (key.includes('pool-cmo')) {
    return { skin: '#eab894', hair: 'curly', hairColor: '#c2563f', hatColor: '#c7714d', pants: '#4a3f35', shoes: '#2b2f2c', accessory: 'none', height: 1.0 };
  }
  if (key.includes('pool-chro')) {
    return { skin: '#b07650', hair: 'short', hairColor: '#9ea3a8', hatColor: '#5f7d64', pants: '#3a3f3b', shoes: '#1d201e', accessory: 'headset', height: 0.99 };
  }
  if (key.includes('pool-ethics')) {
    return { skin: '#f6d3b3', hair: 'long', hairColor: '#2b2220', hatColor: '#5f7d64', pants: '#2f3a4a', shoes: '#1d201e', accessory: 'glasses', height: 1.0 };
  }
  if (key.includes('pool-sentinel')) {
    return { skin: '#c58a63', hair: 'cap', hairColor: '#1f1f2e', hatColor: '#3b403c', pants: '#283238', shoes: '#1d201e', accessory: 'headset', height: 1.01 };
  }
  const rng = mulberry32(hashString(key) ^ 0x9e3779b9);
  const pick = <T>(arr: readonly T[]) => arr[Math.floor(rng() * arr.length)];
  const hair = pick(HAIRS);
  let accessory = pick(ACCESSORIES);
  // caps/beanies + headsets clash visually; glasses are fine.
  if ((hair === 'beanie' || hair === 'cap') && accessory === 'headset') accessory = 'glasses';
  return {
    skin: pick(SKINS),
    hair,
    hairColor: pick(HAIR_COLORS),
    hatColor: pick(HATS),
    pants: pick(PANTS),
    shoes: pick(SHOES),
    accessory,
    height: 0.96 + rng() * 0.08,
  };
}
