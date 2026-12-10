import { LogoIcon } from '@flinttrade/design-system/brand';
import { REPO_URL } from '@flinttrade/design-system/repository';
import type { BaseLayoutProps } from 'fumadocs-ui/layouts/shared';

export function baseOptions(): BaseLayoutProps {
  return {
    githubUrl: REPO_URL,
    nav: {
      title: (
        <span className="inline-flex items-center gap-2 font-semibold">
          <LogoIcon size={20} aria-hidden="true" />
          FlintTrade
        </span>
      ),
      url: '/',
    },
    links: [
      { text: 'Docs', url: '/docs', active: 'nested-url' },
      { text: 'API', url: '/api-reference', active: 'url' },
      { text: 'MCP', url: '/mcp', active: 'url' },
      { text: 'Contribute', url: '/contribute', active: 'url' },
    ],
  };
}
