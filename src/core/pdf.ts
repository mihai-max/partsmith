/** A tiny PDF 1.4 writer. All lengths are millimetres from the TOP-LEFT corner of the page; font sizes are points. */

export type Rgb = [number, number, number];

const K = 72 / 25.4;

// Advance widths of the standard fonts for WinAnsi codes 32 to 255 ("556x3" is 556 three times).
const table = (s: string) => s.split(' ').flatMap((e) => { const [w, n] = e.split('x'); return Array<number>(Number(n ?? 1)).fill(Number(w)); });
const REGULAR = table('278x2 355 556x2 889 667 191 333x2 389 584 278 333 278x2 556x10 278x2 584x3 556 1015 667x2 722x2 667 611 778 722 278 500 667 556 833 722 778 667 778 722 667 611 722 667 944 667x2 611 278x3 469 556 333 556x2 500 556x2 278 556x2 222x2 500 222 833 556x4 333 500 278 556 500 722 500x3 334 260 334 584 350 556 350 222 556 333 1000 556x2 333 1000 667 333 1000 350 611 350x2 222x2 333x2 350 556 1000 333 1000 500 333 944 350 500 667 278 333 556x4 260 556 333 737 370 556 584 333 737 333 400 584 333x3 556 537 278 333x2 365 556 834x3 611 667x6 1000 722 667x4 278x4 722x2 778x5 584 778 722x4 667x2 611 556x6 889 500 556x4 278x4 556x7 584 611 556x4 500 556 500');
const BOLD = table('278 333 474 556x2 889 722 238 333x2 389 584 278 333 278x2 556x10 333x2 584x3 611 975 722x4 667 611 778 722 278 556 722 611 833 722 778 667 778 722 667 611 722 667 944 667x2 611 333 278 333 584 556 333 556 611 556 611 556 333 611x2 278x2 556 278 889 611x4 389 556 333 611 556 778 556x2 500 389 280 389 584 350 556 350 278 556 500 1000 556x2 333 1000 667 333 1000 350 611 350x2 278x2 500x2 350 556 1000 333 1000 556 333 944 350 500 667 278 333 556x4 280 556 333 737 370 556 584 333 737 333 400 584 333x3 611 556 278 333x2 365 556 834x3 611 722x6 1000 722 667x4 278x4 722x2 778x5 584 778 722x4 667x2 611 556x6 889 556x5 278x4 611x7 584 611x5 556 611 556');

// WinAnsi codes 0x80 to 0x9F; a space marks an unused code.
const HIGH = new Map([...'€ ‚ƒ„…†‡ˆ‰Š‹Œ Ž  ‘’“”•–—˜™š›œ žŸ'].map((c, i): [string, number] => [c, 0x80 + i]).filter(([c]) => c !== ' '));
// Letters that Unicode does not split into base and accent, and look-alikes.
const PLAIN: Record<string, string> = { ł: 'l', Ł: 'L', đ: 'd', Đ: 'D', ħ: 'h', Ħ: 'H', ı: 'i', ŧ: 't', Ŧ: 'T', '−': '-', '‐': '-', '‑': '-', '\u2009': ' ', '\u202f': ' ' };

/** WinAnsi codes of a string. Unknown accents fall back to the base letter, anything else to "?". */
export function winAnsi(s: string): number[] {
  const out: number[] = [];
  for (const c of s.normalize('NFC')) {
    const u = c.codePointAt(0)!;
    if (u < 32) out.push(32);
    else if (u === 0xad || /\p{M}/u.test(c)) continue;
    else if (u < 0x7f || (u >= 0xa0 && u <= 0xff)) out.push(u);
    else if (HIGH.has(c)) out.push(HIGH.get(c)!);
    else {
      const b = PLAIN[c] ?? c.normalize('NFD').replace(/\p{M}/gu, '');
      const v = b.length === 1 ? b.charCodeAt(0) : 0;
      out.push((v >= 32 && v < 0x7f) || (v >= 0xa0 && v <= 0xff) ? v : 63);
    }
  }
  return out;
}

/** Width in millimetres. */
export function textWidth(s: string, sizePt: number, bold = false): number {
  const w = bold ? BOLD : REGULAR;
  return (winAnsi(s).reduce((a, c) => a + w[c - 32], 0) / 1000) * (sizePt / K);
}

export function wrapText(s: string, maxMm: number, sizePt: number, bold = false): string[] {
  const out: string[] = [];
  const fits = (t: string) => textWidth(t, sizePt, bold) <= maxMm + 1e-6;
  for (const para of s.split(/\r?\n/)) {
    let line = '';
    for (let word of para.split(/[ \t]+/).filter(Boolean)) {
      if (line && fits(`${line} ${word}`)) { line += ` ${word}`; continue; }
      if (line) out.push(line);
      // A word wider than the column is broken between letters.
      while (!fits(word)) {
        const cs = [...word];
        let n = 1;
        while (n < cs.length && fits(cs.slice(0, n + 1).join(''))) n++;
        if (n >= cs.length) break;
        out.push(cs.slice(0, n).join(''));
        word = cs.slice(n).join('');
      }
      line = word;
    }
    out.push(line);
  }
  return out;
}

const num = (v: number) => { if (!Number.isFinite(v)) throw new Error('PDF: a coordinate is not a number'); return String(+v.toFixed(4)).replace(/^-?\d(\.\d+)?e-\d+$/, '0'); };
const rgb = (c: Rgb, op: 'rg' | 'RG') => `${c.map((v) => num(Math.min(1, Math.max(0, v)))).join(' ')} ${op}`;
const literal = (s: string) => `(${winAnsi(s).map((c) => (c === 40 || c === 41 || c === 92 ? `\\${String.fromCharCode(c)}` : c > 126 ? `\\${c.toString(8).padStart(3, '0')}` : String.fromCharCode(c))).join('')})`;
const utf16 = (s: string) => { let h = 'FEFF'; for (let i = 0; i < s.length; i++) h += s.charCodeAt(i).toString(16).padStart(4, '0').toUpperCase(); return `<${h}>`; };

function jpegSpace(b: Uint8Array): string {
  for (let i = 2; i + 9 < b.length && b[i] === 0xff;) {
    const m = b[i + 1];
    if (m === 0xff) { i++; continue; }
    if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return b[i + 9] === 1 ? '/DeviceGray' : b[i + 9] === 4 ? '/DeviceCMYK' : '/DeviceRGB';
    i += 2 + ((b[i + 2] << 8) | b[i + 3]);
  }
  return '/DeviceRGB';
}

export class Pdf {
  private pages: { w: number; h: number; ops: string[]; clips: number }[] = [];
  private images: { bytes: Uint8Array; w: number; h: number }[] = [];

  get pageCount(): number { return this.pages.length; }
  private get page() { const p = this.pages.at(-1); if (!p) throw new Error('PDF: call addPage first'); return p; }
  private x(v: number) { return num(v * K); }
  private y(v: number) { return num((this.page.h - v) * K); }
  private draw(...ops: string[]) { this.page.ops.push(`q ${ops.filter(Boolean).join(' ')} Q`); }

  addPage(widthMm: number, heightMm: number): void { this.pages.push({ w: widthMm, h: heightMm, ops: [], clips: 0 }); }

  /** `y` is the baseline; `x` is the left end, the centre or the right end, by `align`. */
  text(x: number, y: number, s: string, sizePt: number, o: { bold?: boolean; align?: 'left' | 'center' | 'right'; color?: Rgb } = {}): void {
    const shift = o.align === 'center' ? 0.5 : o.align === 'right' ? 1 : 0;
    const left = x - (shift && shift * textWidth(s, sizePt, o.bold));
    this.draw(rgb(o.color ?? [0, 0, 0], 'rg'), `BT /${o.bold ? 'F2' : 'F1'} ${num(sizePt)} Tf ${this.x(left)} ${this.y(y)} Td ${literal(s)} Tj ET`);
  }
  textWidth(s: string, sizePt: number, bold = false): number { return textWidth(s, sizePt, bold); }
  wrap(s: string, maxMm: number, sizePt: number, bold = false): string[] { return wrapText(s, maxMm, sizePt, bold); }

  line(x1: number, y1: number, x2: number, y2: number, o: { width?: number; color?: Rgb; dash?: number[] } = {}): void {
    this.draw(rgb(o.color ?? [0, 0, 0], 'RG'), `${this.x(o.width ?? 0.2)} w`, o.dash?.length ? `[${o.dash.map((d) => this.x(d)).join(' ')}] 0 d` : '', `${this.x(x1)} ${this.y(y1)} m ${this.x(x2)} ${this.y(y2)} l S`);
  }

  /** Draws a black outline when neither stroke nor fill is given. */
  rect(x: number, y: number, w: number, h: number, o: { stroke?: Rgb; fill?: Rgb; width?: number } = {}): void {
    const stroke = o.stroke ?? (o.fill ? undefined : ([0, 0, 0] as Rgb));
    this.draw(stroke ? `${rgb(stroke, 'RG')} ${this.x(o.width ?? 0.2)} w` : '', o.fill ? rgb(o.fill, 'rg') : '', `${this.x(x)} ${this.y(y + h)} ${this.x(w)} ${this.x(h)} re`, stroke && o.fill ? 'B' : stroke ? 'S' : 'f');
  }

  /** Closed rings as one path, filled even-odd. Fill only: give `fill` and `width: 0`. */
  polygons(rings: [number, number][][], o: { width?: number; color?: Rgb; fill?: Rgb } = {}): void {
    const path = rings.filter((r) => r.length > 1).map((r) => `${r.map(([x, y], i) => `${this.x(x)} ${this.y(y)} ${i ? 'l' : 'm'}`).join('\n')} h`).join('\n');
    if (!path) return;
    const stroke = o.width !== 0;
    this.draw(stroke ? `${rgb(o.color ?? [0, 0, 0], 'RG')} ${this.x(o.width ?? 0.2)} w 1 j` : '', o.fill ? rgb(o.fill, 'rg') : '', path, o.fill ? (stroke ? 'B*' : 'f*') : stroke ? 'S' : 'n');
  }

  clip(x: number, y: number, w: number, h: number): void {
    this.page.clips++;
    this.page.ops.push(`q ${this.x(x)} ${this.y(y + h)} ${this.x(w)} ${this.x(h)} re W n`);
  }
  unclip(): void {
    if (!this.page.clips) return;
    this.page.clips--;
    this.page.ops.push('Q');
  }

  jpeg(x: number, y: number, w: number, h: number, bytes: Uint8Array, pxW: number, pxH: number): void {
    let i = this.images.findIndex((m) => m.bytes === bytes);
    if (i < 0) i = this.images.push({ bytes, w: pxW, h: pxH }) - 1;
    this.draw(`${this.x(w)} 0 0 ${this.x(h)} ${this.x(x)} ${this.y(y + h)} cm /I${i} Do`);
  }

  output(title: string): Uint8Array {
    if (!this.pages.length) throw new Error('PDF: no pages');
    const latin = (s: string) => Uint8Array.from(s, (c) => c.charCodeAt(0));
    const chunks: Uint8Array[] = [], offsets: number[] = [];
    let size = 0;
    const put = (b: Uint8Array | string) => { const u = typeof b === 'string' ? latin(b) : b; chunks.push(u); size += u.length; };
    const obj = (body: string, stream?: Uint8Array) => {
      offsets.push(size);
      put(`${offsets.length} 0 obj\n${body}\n`);
      if (stream) { put('stream\n'); put(stream); put('\nendstream\n'); }
      put('endobj\n');
    };
    // 1 catalog, 2 page tree, 3 and 4 fonts, 5 resources, 6 info, then images, then page and content pairs.
    const img = 7, first = img + this.images.length;
    put('%PDF-1.4\n%\xe2\xe3\xcf\xd3\n');
    obj('<< /Type /Catalog /Pages 2 0 R /ViewerPreferences << /PrintScaling /None /DisplayDocTitle true >> >>');
    obj(`<< /Type /Pages /Count ${this.pages.length} /Kids [${this.pages.map((_, i) => `${first + i * 2} 0 R`).join(' ')}] >>`);
    for (const f of ['Helvetica', 'Helvetica-Bold']) obj(`<< /Type /Font /Subtype /Type1 /BaseFont /${f} /Encoding /WinAnsiEncoding >>`);
    obj(`<< /Font << /F1 3 0 R /F2 4 0 R >> /XObject << ${this.images.map((_, i) => `/I${i} ${img + i} 0 R`).join(' ')} >> >>`);
    obj(`<< /Title ${utf16(title)} /Producer (Partsmith) >>`);
    for (const m of this.images) {
      const cs = jpegSpace(m.bytes);
      obj(`<< /Type /XObject /Subtype /Image /Width ${m.w} /Height ${m.h} /ColorSpace ${cs} /BitsPerComponent 8${cs === '/DeviceCMYK' ? ' /Decode [1 0 1 0 1 0 1 0]' : ''} /Filter /DCTDecode /Length ${m.bytes.length} >>`, m.bytes);
    }
    this.pages.forEach((p, i) => {
      obj(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${num(p.w * K)} ${num(p.h * K)}] /Resources 5 0 R /Contents ${first + i * 2 + 1} 0 R >>`);
      const s = latin([...p.ops, ...Array<string>(p.clips).fill('Q')].join('\n'));
      obj(`<< /Length ${s.length} >>`, s);
    });
    const xref = size, n = offsets.length + 1;
    put(`xref\n0 ${n}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`);
    put(`trailer\n<< /Size ${n} /Root 1 0 R /Info 6 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
    const out = new Uint8Array(size);
    let at = 0;
    for (const c of chunks) { out.set(c, at); at += c.length; }
    return out;
  }
}
