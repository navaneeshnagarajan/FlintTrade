/**
 * Brand parity guard — the site hero must render the same wordmark and
 * six-word slogan as the terminal WelcomeRoute, sourced from the
 * design-system brand copy (the single source of truth).
 */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  BRAND_MODES_LINE,
  BRAND_SLOGAN_SENTENCE,
  BRAND_SLOGAN_WORDS,
  BRAND_VALUE_LINE,
  BRAND_WORDMARK,
} from '@flinttrade/design-system/brand';

const pageSource = readFileSync(resolve(process.cwd(), 'src/app/page.tsx'), 'utf8');
const layoutSource = readFileSync(resolve(process.cwd(), 'src/app/layout.tsx'), 'utf8');

describe('brand parity (site hero vs design-system brand copy)', () => {
  it('pins the canonical wordmark and six-word slogan', () => {
    expect(BRAND_WORDMARK).toBe('FlintTrade');
    expect([...BRAND_SLOGAN_WORDS]).toEqual([
      'Learn',
      'Invest',
      'Trade',
      'Automate',
      'Analyse',
      'Evolve',
    ]);
    expect(BRAND_SLOGAN_SENTENCE).toBe('Learn. Invest. Trade. Automate. Analyse. Evolve.');
    expect(BRAND_VALUE_LINE).toBe(
      'Open-source self-hosted trading software for manual, automated, algorithmic, and AI-assisted workflows.',
    );
    expect(BRAND_MODES_LINE).toBe(
      'Example runs on sample data without a broker. Practice fills market orders on stocks and futures at the live price from a connected broker.',
    );
  });

  it('renders the hero from the shared brand constants', () => {
    expect(pageSource).toContain('const sloganWords = BRAND_SLOGAN_WORDS');
    expect(pageSource).toContain('{BRAND_SLOGAN_SENTENCE}');
    expect(pageSource).toContain('BRAND_WORDMARK.split(');
    expect(pageSource).toContain('{BRAND_VALUE_LINE}');
    expect(layoutSource).toContain('description: BRAND_VALUE_LINE');
    expect(pageSource).not.toContain('manual orders, automation, and AI-assisted workflows');
    expect(pageSource).not.toContain('example data work without a broker');
    expect(layoutSource).not.toContain('built with Python, React, TypeScript, and Rust');
  });

  it('carries no stale hard-coded slogan words', () => {
    // The pre-parity hero rendered 'Inspect', 'Build', 'Test' instead of the
    // brand's Learn / Invest / Trade. Any literal slogan array is a
    // regression back to drift.
    expect(pageSource).not.toContain("'Inspect'");
    expect(pageSource).not.toMatch(/sloganWords\s*=\s*\[/);
    expect(pageSource).not.toContain('Inspect. Build. Test.');
  });
});
