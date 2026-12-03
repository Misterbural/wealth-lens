import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

// Un texte passé à esc() ne doit pas contenir d'entité HTML : elle s'afficherait telle quelle (« &amp; »).
test('textes traduits échappés : pas d’entité HTML déjà échappée', () => {
  const dir = path.join(import.meta.dirname, '..', 'public');
  const bad = [];
  for (const f of fs.readdirSync(dir).filter((n) => n.endsWith('.js'))) {
    fs.readFileSync(path.join(dir, f), 'utf8').split('\n').forEach((line, i) => {
      for (const m of line.matchAll(/esc\((?:tr|t)\(([^)]*)\)\)/g)) {
        if (/&(?:amp|lt|gt|quot|nbsp|#\d+);/.test(m[1])) bad.push(`${f}:${i + 1}: ${m[0]}`);
      }
    });
  }
  assert.deepEqual(bad, []);
});
