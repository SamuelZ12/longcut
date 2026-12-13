import { parse } from 'dotenv';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

// Standalone commands preserve shell overrides and values containing '='.
export function loadLocalEnv(hint: string | false = '') {
  try {
    const file = readFileSync(resolve(process.cwd(), '.env.local'), 'utf-8');
    for (const [key, value] of Object.entries(parse(file))) process.env[key] ??= value;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    if (hint === false) return;
    console.error('⚠️  Warning: Could not load .env.local file');
    if (hint) console.error(hint);
  }
}
