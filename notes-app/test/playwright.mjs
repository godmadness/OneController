// Playwright of this project, or the one among the global packages.

import { execSync } from 'node:child_process';
import { createRequire } from 'node:module';

export const { chromium } = findPlaywright();

function findPlaywright() {
  for (const place of [() => import.meta.url, () => `${execSync('npm root -g', { encoding: 'utf8' }).trim()}/`]) {
    try {
      return createRequire(place())('playwright');
    } catch {
      // Look in the next place.
    }
  }
  console.error('Playwright is missing: npm install --no-save playwright && npx playwright install chromium');
  process.exit(1);
}
