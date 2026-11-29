import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it, vi } from 'vitest';

import {
  findUnpinnedDependencies,
  isDirectExecution,
  isExactVersion,
  runCheckDepsCli,
} from './check-deps';

describe('scripts/check-deps', () => {
  describe('isExactVersion', () => {
    it('accepts exact semver versions including prerelease and build metadata', () => {
      expect(isExactVersion('4.13.23')).toBe(true);
      expect(isExactVersion('1.0.0-rc.1')).toBe(true);
      expect(isExactVersion('2.3.4+build.5')).toBe(true);
    });

    it('rejects caret, tilde, wildcard, comparator, and tag specifiers', () => {
      expect(isExactVersion('^4.13.23')).toBe(false);
      expect(isExactVersion('~4.13.23')).toBe(false);
      expect(isExactVersion('>=4.13.0')).toBe(false);
      expect(isExactVersion('*')).toBe(false);
      expect(isExactVersion('latest')).toBe(false);
      expect(isExactVersion('4.13')).toBe(false);
    });
  });

  describe('findUnpinnedDependencies', () => {
    it('returns an empty list when all sections use exact versions or are omitted', () => {
      expect(
        findUnpinnedDependencies({
          dependencies: { hono: '4.13.23' },
          devDependencies: { vitest: '5.1.2' },
        }),
      ).toEqual([]);
      expect(findUnpinnedDependencies({})).toEqual([]);
    });

    it('reports violations across dependencies, devDependencies, and optionalDependencies', () => {
      expect(
        findUnpinnedDependencies({
          dependencies: { hono: '^4.13.23', zod: '4.6.7' },
          devDependencies: { eslint: '~9.39.2' },
          optionalDependencies: { fsevents: '>=2.0.0' },
        }),
      ).toEqual([
        { section: 'dependencies', name: 'hono', specifier: '^4.13.23' },
        { section: 'devDependencies', name: 'eslint', specifier: '~9.39.2' },
        { section: 'optionalDependencies', name: 'fsevents', specifier: '>=2.0.0' },
      ]);
    });
  });

  describe('isDirectExecution', () => {
    it('returns true only when the entry argument resolves to the module URL path', () => {
      const scriptPath = resolve('scripts/check-deps.ts');
      const scriptUrl = pathToFileURL(scriptPath).href;

      expect(isDirectExecution(scriptUrl, scriptPath)).toBe(true);
      expect(isDirectExecution(scriptUrl, 'scripts/check-deps.ts')).toBe(true);
      expect(isDirectExecution(scriptUrl, 'scripts/other.ts')).toBe(false);
      expect(isDirectExecution(scriptUrl, '')).toBe(false);
      expect(isDirectExecution(scriptUrl, undefined)).toBe(false);
    });
  });

  describe('runCheckDepsCli', () => {
    it('passes against the repository package.json using default stdout writer', () => {
      const chunks: string[] = [];
      const stdoutSpy = vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
        chunks.push(String(chunk));
        return true;
      });

      try {
        const exitCode = runCheckDepsCli();
        expect(exitCode).toBe(0);
        expect(chunks.join('')).toContain('pinned to exact versions');
      } finally {
        stdoutSpy.mockRestore();
      }
    });

    it('returns exit code 1 and writes violations to stderr when unpinned versions exist', () => {
      const tempDir = mkdtempSync(join(tmpdir(), 'check-deps-'));
      const manifestPath = join(tempDir, 'package.json');
      writeFileSync(manifestPath, JSON.stringify({ dependencies: { hono: '^4.13.23' } }), 'utf8');

      const errChunks: string[] = [];
      const stderrSpy = vi.spyOn(process.stderr, 'write').mockImplementation((chunk) => {
        errChunks.push(String(chunk));
        return true;
      });

      try {
        const exitCode = runCheckDepsCli(manifestPath);
        expect(exitCode).toBe(1);
        expect(errChunks.join('')).toContain('dependencies.hono: "^4.13.23"');
      } finally {
        stderrSpy.mockRestore();
        rmSync(tempDir, { recursive: true, force: true });
      }
    });
  });
});
