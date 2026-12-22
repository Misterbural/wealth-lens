// Custom uploaded broker / institution logos stored in <runtimeDataDir>/custom-logos/.
// Safe filename generation, MIME validation, SVG script stripping, and 512 KB size cap.

import fs from 'node:fs';
import path from 'node:path';

const MAX_LOGO_BYTES = 512 * 1024;
const MIME_TO_EXT = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'image/svg+xml': 'svg',
};
const EXT_TO_MIME = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  svg: 'image/svg+xml',
};

const SAFE_FILE_RE = /^[a-z0-9][a-z0-9._-]{0,80}\.(png|jpg|jpeg|webp|svg)$/i;

const SVG_TAG = (name) => `(?:[\\w-]+:)?${name}`;
const ACTIVE_SVG = [
  new RegExp(`<(${SVG_TAG('(?:script|foreignObject|iframe|object|embed)')})\\b[^>]*/>`, 'gi'),
  new RegExp(`<(${SVG_TAG('(?:script|foreignObject|iframe|object|embed)')})\\b[^>]*>[\\s\\S]*?</\\1\\s*>`, 'gi'),
  /(?<=[\s/"'])on[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi,
  /(?:[\w-]+:)?href\s*=\s*(?:"\s*javascript:[^"]*"|'\s*javascript:[^']*')/gi,
];
const ACTIVE_LEFT = new RegExp(`<${SVG_TAG('(?:script|foreignObject|iframe|object|embed)')}\\b|<[^>]*[\\s/"']on[a-z]+\\s*=|javascript:`, 'i');

function sanitizeSvg(buf) {
  let s = buf.toString('utf8');
  if (!/<svg[\s>]/i.test(s)) throw new Error('Invalid SVG file.');
  // Strip active content, again until nothing changes: removing a piece can reveal another one.
  for (let before = null; before !== s;) {
    before = s;
    for (const re of ACTIVE_SVG) s = s.replace(re, '');
  }
  if (ACTIVE_LEFT.test(s)) throw new Error('This SVG contains scripts. Please upload a plain image.');
  return Buffer.from(s, 'utf8');
}

function slugify(name) {
  return String(name || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40) || 'broker';
}

export function openCustomLogos(dir) {
  const folder = dir ? path.join(dir, 'custom-logos') : null;

  return {
    list() {
      if (!folder || !fs.existsSync(folder)) return [];
      return fs
        .readdirSync(folder)
        .filter((f) => SAFE_FILE_RE.test(f))
        .sort()
        .map((file) => ({
          id: `custom:${file}`,
          file,
          label: file.replace(/\.[^.]+$/, '').replace(/[-_]+/g, ' '),
          url: `/logos/custom/${encodeURIComponent(file)}`,
        }));
    },
    save({ name, dataUrl }) {
      if (!folder) throw new Error('Custom logo storage is unavailable in memory-only mode.');
      const m = /^data:(image\/(?:png|jpeg|webp|svg\+xml));base64,([A-Za-z0-9+/=\s]+)$/i.exec(String(dataUrl || ''));
      if (!m) throw new Error('Unsupported logo format. Please upload PNG, JPEG, WebP, or SVG.');
      const mime = m[1].toLowerCase();
      const ext = MIME_TO_EXT[mime];
      let buf = Buffer.from(m[2].replace(/\s+/g, ''), 'base64');
      if (!buf.length || buf.length > MAX_LOGO_BYTES) throw new Error('Logo image must be smaller than 512 KB.');
      if (ext === 'svg') buf = sanitizeSvg(buf);
      fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
      const base = slugify(name);
      const file = `${base}.${ext}`;
      if (!SAFE_FILE_RE.test(file)) throw new Error('Invalid logo name.');
      fs.writeFileSync(path.join(folder, file), buf);
      return {
        id: `custom:${file}`,
        file,
        label: String(name || base).trim().slice(0, 80) || base,
        url: `/logos/custom/${encodeURIComponent(file)}`,
      };
    },
    remove(fileOrId) {
      if (!folder) return false;
      const file = String(fileOrId || '').replace(/^custom:/, '');
      if (!SAFE_FILE_RE.test(file)) throw new Error('Invalid custom logo filename.');
      const full = path.join(folder, file);
      if (fs.existsSync(full)) fs.rmSync(full, { force: true });
      return true;
    },
    read(file) {
      if (!folder || !SAFE_FILE_RE.test(file || '')) return null;
      const full = path.join(folder, file);
      if (!fs.existsSync(full)) return null;
      const ext = path.extname(file).slice(1).toLowerCase();
      return { body: fs.readFileSync(full), type: EXT_TO_MIME[ext] || 'application/octet-stream' };
    },
  };
}
