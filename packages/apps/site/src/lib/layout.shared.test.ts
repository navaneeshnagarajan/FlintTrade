/** @vitest-environment jsdom */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, vi } from 'vitest';

import { REPO_URL } from '@flinttrade/design-system/repository';

import { SiteHeader } from '@/components/site-header';

import { baseOptions } from './layout.shared';

function readSite(relativePath: string): string {
  return readFileSync(resolve(process.cwd(), relativePath), 'utf8');
}

const CORE_REPOSITORY_IMPORT = /import \{[^}]*\bREPO_URL\b[^}]*\} from '@flinttrade\/design-system\/repository'/;

describe('shared Fumadocs layout options', () => {
  it('keeps exactly one GitHub control via githubUrl, not a duplicate icon link', () => {
    const shared = readSite('src/lib/layout.shared.tsx');
    const docsLayout = readSite('src/app/docs/layout.tsx');

    expect(docsLayout).toContain('baseOptions()');
    expect(baseOptions().githubUrl).toBe(REPO_URL);
    expect(shared).toMatch(CORE_REPOSITORY_IMPORT);
    expect(shared).not.toMatch(/type:\s*'icon'[\s\S]*GitHub/);
    expect(shared).not.toContain("text: 'GitHub'");
    expect(shared).not.toContain('GithubIcon');
  });

  it('keeps a single GitHub control on the marketing header', async () => {
    const header = readSite('src/components/site-header.tsx');
    const matches = header.match(/github-link/g) ?? [];

    expect(matches).toHaveLength(1);
    expect(header).toMatch(CORE_REPOSITORY_IMPORT);

    vi.stubGlobal('React', React);
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    try {
      await act(async () => root.render(React.createElement(SiteHeader)));
      const links = container.querySelectorAll('a.github-link');
      expect(links).toHaveLength(1);
      expect(links[0]?.getAttribute('href')).toBe(REPO_URL);
    } finally {
      await act(async () => root.unmount());
      container.remove();
      vi.unstubAllGlobals();
    }
  });
});
