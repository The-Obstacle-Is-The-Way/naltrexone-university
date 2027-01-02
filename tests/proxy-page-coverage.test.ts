import { globSync } from 'node:fs';
import path from 'node:path';
import { unstable_doesMiddlewareMatch } from 'next/experimental/testing/server';
import { describe, expect, it } from 'vitest';
import { config } from '@/proxy';

// Clerk refuses to say who is signed in at an address that the proxy skips, so
// a page there can only fail. The proxy skips addresses with a file ending, and
// a page with a [segment] takes an address with any ending.
const pageAddresses = globSync('app/**/page.tsx', {
  cwd: path.resolve(import.meta.dirname, '..'),
}).map(
  (file) =>
    `/${file
      .split(path.sep)
      .slice(1, -1)
      .filter((folder) => !folder.startsWith('('))
      .map((folder) => (folder.startsWith('[') ? 'x.png' : folder))
      .join('/')}`,
);

const isChecked = (url: string) =>
  unstable_doesMiddlewareMatch({ config, url });

describe('the addresses that the proxy checks', () => {
  it.each(pageAddresses)('include the page at %s', (address) => {
    expect(isChecked(address)).toBe(true);
  });

  it('include pages with and without a part that can end in anything', () => {
    expect(pageAddresses).toEqual(
      expect.arrayContaining(['/', '/pricing', '/app/questions/x.png']),
    );
  });

  it.each([
    '/favicon.ico',
    '/_next/static/chunks/main.js',
    '/wp-includes/style.css',
  ])('leave out the file %s', (address) => {
    expect(isChecked(address)).toBe(false);
  });
});
