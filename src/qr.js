// Zero-dependency ISO/IEC 18004 QR Code encoder & SVG renderer (Byte mode, ECC Level M, Versions 1..10).
// Supports UTF-8 payloads up to 213 bytes — ideal for otpauth://totp/... URIs.

const ALIGN = [
  [],
  [],
  [6, 18],
  [6, 22],
  [6, 26],
  [6, 30],
  [6, 34],
  [6, 22, 38],
  [6, 24, 42],
  [6, 26, 46],
  [6, 28, 50],
];

// ISO/IEC 18004 Table 9 — Error Correction Level M (Versions 1..10):
// { data: total data codewords, ec: EC codewords per block, blocks: [[count, dataWordsPerBlock], ...] }
const SPEC_M = [
  null,
  { data: 16, ec: 10, blocks: [[1, 16]] },
  { data: 28, ec: 16, blocks: [[1, 28]] },
  { data: 44, ec: 26, blocks: [[1, 44]] },
  { data: 64, ec: 18, blocks: [[2, 32]] },
  { data: 86, ec: 24, blocks: [[2, 43]] },
  { data: 108, ec: 16, blocks: [[4, 27]] },
  { data: 124, ec: 18, blocks: [[4, 31]] },
  { data: 154, ec: 22, blocks: [[2, 38], [2, 39]] },
  { data: 182, ec: 22, blocks: [[3, 36], [2, 37]] },
  { data: 216, ec: 26, blocks: [[4, 43], [1, 44]] },
];

// GF(256) arithmetic with primitive polynomial 0x11D.
const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
{
  let x = 1;
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) GF_EXP[i] = GF_EXP[i - 255];
}
const gfMul = (a, b) => (a && b ? GF_EXP[GF_LOG[a] + GF_LOG[b]] : 0);

function rsGenerator(degree) {
  let poly = [1];
  for (let i = 0; i < degree; i++) {
    const next = new Array(poly.length + 1).fill(0);
    const factor = GF_EXP[i];
    for (let j = 0; j < poly.length; j++) {
      next[j] ^= poly[j];
      next[j + 1] ^= gfMul(poly[j], factor);
    }
    poly = next;
  }
  return poly;
}

function rsRemainder(data, ecLen) {
  const gen = rsGenerator(ecLen);
  const rem = new Uint8Array(ecLen);
  for (const b of data) {
    const factor = b ^ rem[0];
    rem.copyWithin(0, 1);
    rem[ecLen - 1] = 0;
    if (factor) {
      for (let i = 0; i < ecLen; i++) rem[i] ^= gfMul(gen[i + 1], factor);
    }
  }
  return rem;
}

function formatBits(mask) {
  // Level M = 00, mask = 0..7 -> 5-bit value.
  const data = mask & 7;
  let rem = data << 10;
  for (let i = 14; i >= 10; i--) {
    if (rem & (1 << i)) rem ^= 0x537 << (i - 10);
  }
  return ((data << 10) | rem) ^ 0x5412;
}

function versionBits(ver) {
  let rem = ver << 12;
  for (let i = 17; i >= 12; i--) {
    if (rem & (1 << i)) rem ^= 0x1f25 << (i - 12);
  }
  return (ver << 12) | rem;
}

function chooseVersion(byteLen) {
  for (let v = 1; v <= 10; v++) {
    const countBits = v < 10 ? 8 : 16;
    const neededBits = 4 + countBits + byteLen * 8;
    if (neededBits <= SPEC_M[v].data * 8) return v;
  }
  throw new Error(`QR payload too long (${byteLen} bytes, max 213 bytes).`);
}

function encodeCodewords(bytes, version) {
  const spec = SPEC_M[version];
  const bits = [];
  const pushBits = (val, len) => {
    for (let i = len - 1; i >= 0; i--) bits.push((val >>> i) & 1);
  };
  // Byte mode indicator = 0100.
  pushBits(0b0100, 4);
  pushBits(bytes.length, version < 10 ? 8 : 16);
  for (const b of bytes) pushBits(b, 8);

  const capBits = spec.data * 8;
  const term = Math.min(4, capBits - bits.length);
  pushBits(0, term);
  while (bits.length % 8 !== 0) bits.push(0);

  const dataWords = [];
  for (let i = 0; i < bits.length; i += 8) {
    let byte = 0;
    for (let j = 0; j < 8; j++) byte = (byte << 1) | bits[i + j];
    dataWords.push(byte);
  }
  for (let pad = 0; dataWords.length < spec.data; pad++) {
    dataWords.push(pad % 2 === 0 ? 0xec : 0x11);
  }

  // Split into RS blocks and interleave data + EC codewords.
  const dataBlocks = [];
  const ecBlocks = [];
  let offset = 0;
  for (const [count, size] of spec.blocks) {
    for (let i = 0; i < count; i++) {
      const blk = dataWords.slice(offset, offset + size);
      offset += size;
      dataBlocks.push(blk);
      ecBlocks.push(rsRemainder(blk, spec.ec));
    }
  }

  const out = [];
  const maxData = Math.max(...dataBlocks.map((b) => b.length));
  for (let i = 0; i < maxData; i++) {
    for (const blk of dataBlocks) if (i < blk.length) out.push(blk[i]);
  }
  for (let i = 0; i < spec.ec; i++) {
    for (const ec of ecBlocks) out.push(ec[i]);
  }
  return out;
}

function createMatrix(version) {
  const n = 17 + 4 * version;
  // 0 = light, 1 = dark; isFunc marks reserved function modules.
  const mod = Array.from({ length: n }, () => new Uint8Array(n));
  const isFunc = Array.from({ length: n }, () => new Uint8Array(n));
  const setFunc = (r, c, dark) => {
    if (r < 0 || c < 0 || r >= n || c >= n) return;
    mod[r][c] = dark ? 1 : 0;
    isFunc[r][c] = 1;
  };

  // Finder patterns + 1-module separators.
  const drawFinder = (tr, tc) => {
    for (let dr = -1; dr <= 7; dr++) {
      for (let dc = -1; dc <= 7; dc++) {
        const r = tr + dr;
        const c = tc + dc;
        if (r < 0 || c < 0 || r >= n || c >= n) continue;
        const dist = Math.max(Math.abs(dr - 3), Math.abs(dc - 3));
        setFunc(r, c, dist !== 2 && dist !== 4);
      }
    }
  };
  drawFinder(0, 0);
  drawFinder(0, n - 7);
  drawFinder(n - 7, 0);

  // Alignment patterns.
  const centers = ALIGN[version];
  for (const r of centers) {
    for (const c of centers) {
      if ((r === 6 && c === 6) || (r === 6 && c === n - 7) || (r === n - 7 && c === 6)) continue;
      for (let dr = -2; dr <= 2; dr++) {
        for (let dc = -2; dc <= 2; dc++) {
          setFunc(r + dr, c + dc, Math.max(Math.abs(dr), Math.abs(dc)) !== 1);
        }
      }
    }
  }

  // Timing patterns.
  for (let i = 8; i < n - 8; i++) {
    if (!isFunc[6][i]) setFunc(6, i, i % 2 === 0);
    if (!isFunc[i][6]) setFunc(i, 6, i % 2 === 0);
  }

  // Reserve format info + fixed dark module.
  for (let i = 0; i <= 8; i++) {
    if (i !== 6) {
      setFunc(8, i, 0);
      setFunc(i, 8, 0);
    }
  }
  for (let i = n - 8; i < n; i++) {
    setFunc(8, i, 0);
    setFunc(i, 8, 0);
  }
  setFunc(n - 8, 8, 1);

  // Version information for V >= 7.
  if (version >= 7) {
    const vb = versionBits(version);
    for (let i = 0; i < 18; i++) {
      const dark = (vb >>> i) & 1;
      const a = Math.floor(i / 3);
      const b = n - 11 + (i % 3);
      setFunc(a, b, dark);
      setFunc(b, a, dark);
    }
  }

  return { n, mod, isFunc };
}

function placeData(n, mod, isFunc, codewords) {
  let bitIdx = 0;
  const totalBits = codewords.length * 8;
  let upward = true;
  for (let right = n - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let step = 0; step < n; step++) {
      const r = upward ? n - 1 - step : step;
      for (let k = 0; k < 2; k++) {
        const c = right - k;
        if (isFunc[r][c]) continue;
        let bit = 0;
        if (bitIdx < totalBits) {
          bit = (codewords[bitIdx >>> 3] >>> (7 - (bitIdx & 7))) & 1;
          bitIdx++;
        }
        mod[r][c] = bit;
      }
    }
    upward = !upward;
  }
}

const MASK_FN = [
  (r, c) => (r + c) % 2 === 0,
  (r) => r % 2 === 0,
  (_, c) => c % 3 === 0,
  (r, c) => (r + c) % 3 === 0,
  (r, c) => (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0,
  (r, c) => ((r * c) % 2) + ((r * c) % 3) === 0,
  (r, c) => (((r * c) % 2) + ((r * c) % 3)) % 2 === 0,
  (r, c) => (((r + c) % 2) + ((r * c) % 3)) % 2 === 0,
];

function applyFormat(n, mod, mask) {
  const bits = formatBits(mask);
  const b = (i) => (bits >>> i) & 1;
  // Top-left around finder.
  const tl = [
    [8, 0], [8, 1], [8, 2], [8, 3], [8, 4], [8, 5], [8, 7], [8, 8],
    [7, 8], [5, 8], [4, 8], [3, 8], [2, 8], [1, 8], [0, 8],
  ];
  for (let i = 0; i < 15; i++) mod[tl[i][0]][tl[i][1]] = b(14 - i);
  // Bottom-left & top-right copies.
  for (let i = 0; i < 7; i++) mod[n - 1 - i][8] = b(14 - i);
  for (let i = 7; i < 15; i++) mod[8][n - 15 + i] = b(14 - i);
}

function penalty(n, mod) {
  let score = 0;
  // Rule 1: 5+ consecutive same-color modules.
  for (let r = 0; r < n; r++) {
    let run = 1;
    for (let c = 1; c < n; c++) {
      if (mod[r][c] === mod[r][c - 1]) run++;
      else {
        if (run >= 5) score += 3 + (run - 5);
        run = 1;
      }
    }
    if (run >= 5) score += 3 + (run - 5);
  }
  for (let c = 0; c < n; c++) {
    let run = 1;
    for (let r = 1; r < n; r++) {
      if (mod[r][c] === mod[r - 1][c]) run++;
      else {
        if (run >= 5) score += 3 + (run - 5);
        run = 1;
      }
    }
    if (run >= 5) score += 3 + (run - 5);
  }
  // Rule 2: 2x2 solid blocks.
  for (let r = 0; r < n - 1; r++) {
    for (let c = 0; c < n - 1; c++) {
      const v = mod[r][c];
      if (v === mod[r][c + 1] && v === mod[r + 1][c] && v === mod[r + 1][c + 1]) score += 3;
    }
  }
  // Rule 4: dark/light balance.
  let dark = 0;
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) dark += mod[r][c];
  const pct = (dark * 100) / (n * n);
  score += Math.floor(Math.abs(pct - 50) / 5) * 10;
  return score;
}

/** Encode a UTF-8 string into a QR Code boolean matrix `{ size, version, modules }`. */
export function encodeQr(text) {
  const bytes = Buffer.from(String(text ?? ''), 'utf8');
  const version = chooseVersion(bytes.length);
  const codewords = encodeCodewords(bytes, version);
  const { n, mod, isFunc } = createMatrix(version);
  placeData(n, mod, isFunc, codewords);

  let bestMask = 0;
  let bestScore = Infinity;
  let bestMod = null;
  for (let m = 0; m < 8; m++) {
    const candidate = mod.map((row) => new Uint8Array(row));
    const fn = MASK_FN[m];
    for (let r = 0; r < n; r++) {
      for (let c = 0; c < n; c++) {
        if (!isFunc[r][c] && fn(r, c)) candidate[r][c] ^= 1;
      }
    }
    applyFormat(n, candidate, m);
    const s = penalty(n, candidate);
    if (s < bestScore) {
      bestScore = s;
      bestMask = m;
      bestMod = candidate;
    }
  }
  return { size: n, version, mask: bestMask, modules: bestMod };
}

/** Render a crisp, quiet-zone-padded inline SVG QR code suitable for dark & light UIs. */
export function renderQrSvg(text, { margin = 4, sizePx = 196 } = {}) {
  const { size, modules } = encodeQr(text);
  const vb = size + margin * 2;
  const paths = [];
  for (let r = 0; r < size; r++) {
    let c = 0;
    while (c < size) {
      if (!modules[r][c]) {
        c++;
        continue;
      }
      const start = c;
      while (c < size && modules[r][c]) c++;
      paths.push(`M${start + margin},${r + margin}h${c - start}v1h-${c - start}z`);
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${vb} ${vb}" width="${sizePx}" height="${sizePx}" role="img" aria-label="QR code" shape-rendering="crispEdges"><rect width="${vb}" height="${vb}" fill="#ffffff"/><path fill="#111111" d="${paths.join('')}"/></svg>`;
}
