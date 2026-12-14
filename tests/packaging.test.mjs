// Release guarantees: no network-capable code in the skill, valid SKILL.md, a correct upload zip, no secrets.
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { scanPath, scanText } from '../tools/check-secrets.mjs';
import { validateSkill } from '../tools/build-zip.mjs';
import { readZip } from '../tools/zip.mjs';

const SKILL = path.resolve('playwright-self-healing');
const ZIP = path.resolve('dist/playwright-self-healing.zip');
const scripts = (dir = path.join(SKILL, 'scripts')) => readdirSync(dir, { withFileTypes: true })
  .flatMap((d) => (d.isDirectory() ? scripts(path.join(dir, d.name)) : [path.join(dir, d.name)]));

describe('packaging', () => {
  it('skill scripts import only local files and offline Node built-ins', () => {
    const allowed = new Set(['node:fs', 'node:path', 'node:child_process', 'node:module', 'node:os', 'node:url']);
    for (const file of scripts()) {
      const src = readFileSync(file, 'utf-8');
      for (const [, spec] of src.matchAll(/(?:import\s[^'"]*?from\s*|import\s*\(\s*|require\(\s*)['"]([^'"]+)['"]/g)) {
        assert.ok(spec.startsWith('./') || allowed.has(spec), `${path.basename(file)} imports ${spec}`);
      }
      assert.doesNotMatch(src, /\bfetch\s*\(|WebSocket|XMLHttpRequest/, `${path.basename(file)} has a network call`);
    }
  });

  it('SKILL.md frontmatter and folder layout follow the rules', () => {
    const result = validateSkill(SKILL);
    assert.ok(!Array.isArray(result), Array.isArray(result) ? result.join('; ') : '');
    assert.equal(result.name, 'playwright-self-healing');
  });

  it('the upload zip has SKILL.md at its root, no enclosing folder, every skill file, and is under 50 MB', (t) => {
    if (!existsSync(ZIP)) return t.skip('run node tools/build-zip.mjs first');
    const names = readZip(readFileSync(ZIP)).map((e) => e.name);
    assert.ok(names.includes('SKILL.md'));
    assert.ok(!names.some((n) => n.startsWith('playwright-self-healing/')));
    for (const required of ['scripts/selfheal.mjs', 'scripts/lib/guardrails.mjs', 'references/safety-gates.md',
      'assets/demo-project/tests/login.spec.ts', 'assets/example-report.md']) assert.ok(names.includes(required), required);
    assert.ok(statSync(ZIP).size < 50 * 1024 * 1024);
  });

  it('the zip contents are byte-identical to the skill folder', (t) => {
    if (!existsSync(ZIP)) return t.skip('run node tools/build-zip.mjs first');
    for (const e of readZip(readFileSync(ZIP))) {
      assert.ok(readFileSync(path.join(SKILL, e.name)).equals(e.data), `${e.name} differs; rebuild the zip`);
    }
  });

  it('the secret scanner catches planted keys and finds none in the repo', () => {
    const planted = `GEMINI_API_KEY="AIza${'X'.repeat(35)}"\ntoken: ghp_${'a'.repeat(36)}\n`;
    assert.ok(scanText(planted, 'fixture').length >= 2);
    assert.deepEqual(scanPath(path.resolve('.')), []);
  });
});
