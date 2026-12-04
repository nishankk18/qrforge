/**
 * A deliberately tiny PostScript interpreter for tests: it understands exactly the operators our EPS writer emits
 * (after %%EndProlog) and converts the painted shapes back into an SVG, so EPS output can be rasterised and decoded
 * like the SVG output. Unknown operators throw — that doubles as a check that the EPS only uses what we expect.
 */

type Matrix = [number, number, number, number, number, number];
type Value = number | string | { str: string } | { font: true } | { dict: true };

interface GState {
  ctm: Matrix;
  color: [number, number, number];
  lineWidth: number;
}

const identity = (): Matrix => [1, 0, 0, 1, 0, 0];

function multiply(m: Matrix, n: Matrix): Matrix {
  // result = m · n (apply m first, then n) — PostScript's concat is CTM' = m × CTM
  return [
    m[0] * n[0] + m[1] * n[2],
    m[0] * n[1] + m[1] * n[3],
    m[2] * n[0] + m[3] * n[2],
    m[2] * n[1] + m[3] * n[3],
    m[4] * n[0] + m[5] * n[2] + n[4],
    m[4] * n[1] + m[5] * n[3] + n[5],
  ];
}

function apply(m: Matrix, x: number, y: number): [number, number] {
  return [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
}

function tokenize(src: string): Array<{ kind: 'num' | 'name' | 'lit' | 'str'; v: string }> {
  const tokens: Array<{ kind: 'num' | 'name' | 'lit' | 'str'; v: string }> = [];
  let i = 0;
  while (i < src.length) {
    const ch = src[i];
    if (ch === '%') {
      while (i < src.length && src[i] !== '\n') i++;
    } else if (/\s/.test(ch)) {
      i++;
    } else if (ch === '(') {
      let depth = 1;
      let s = '';
      i++;
      while (i < src.length && depth > 0) {
        const c = src[i];
        if (c === '\\') {
          const next = src[i + 1];
          if (/[0-7]/.test(next)) {
            s += String.fromCharCode(Number.parseInt(src.slice(i + 1, i + 4), 8));
            i += 4;
          } else {
            s += next;
            i += 2;
          }
          continue;
        }
        if (c === '(') depth++;
        if (c === ')') depth--;
        if (depth > 0) s += c;
        i++;
      }
      tokens.push({ kind: 'str', v: s });
    } else if (ch === '{' || ch === '}' || ch === '[' || ch === ']') {
      throw new Error(`unexpected "${ch}" in page content`);
    } else {
      let j = i;
      while (j < src.length && !/[\s(){}[\]%/]/.test(src[j])) j++;
      if (ch === '/') {
        j = i + 1;
        while (j < src.length && !/[\s(){}[\]%/]/.test(src[j])) j++;
        tokens.push({ kind: 'lit', v: src.slice(i + 1, j) });
      } else {
        const word = src.slice(i, j);
        tokens.push({ kind: /^[-+]?(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?$/.test(word) ? 'num' : 'name', v: word });
      }
      i = j;
    }
  }
  return tokens;
}

export interface PsResult {
  svg: string;
  width: number;
  height: number;
  /** Number of fill/eofill/stroke operations executed. */
  paints: number;
}

/** Interprets the page content of an EPS produced by renderEps and returns an equivalent SVG. */
export function epsToSvg(eps: string): PsResult {
  const bbox = /%%HiResBoundingBox: 0 0 ([\d.]+) ([\d.]+)/.exec(eps);
  if (!bbox) throw new Error('missing HiResBoundingBox');
  const W = Number(bbox[1]);
  const H = Number(bbox[2]);
  const start = eps.indexOf('%%EndProlog');
  if (start < 0) throw new Error('missing %%EndProlog');
  const tokens = tokenize(eps.slice(start + '%%EndProlog'.length));

  const stack: Value[] = [];
  const pop = (): Value => {
    if (!stack.length) throw new Error('stack underflow');
    return stack.pop() as Value;
  };
  const popNum = (): number => {
    const v = pop();
    if (typeof v !== 'number') throw new Error(`expected number, got ${JSON.stringify(v)}`);
    return v;
  };

  let gs: GState = { ctm: identity(), color: [0, 0, 0], lineWidth: 1 };
  const saved: GState[] = [];
  let path = '';
  let current: [number, number] | null = null;
  const shapes: string[] = [];
  let paints = 0;
  const fmt = (v: number) => Number(v.toFixed(3));
  const dev = (x: number, y: number) => {
    const [dx, dy] = apply(gs.ctm, x, y);
    return `${fmt(dx)} ${fmt(H - dy)}`; // SVG is y-down
  };
  const moveTo = (x: number, y: number) => {
    path += `M${dev(x, y)}`;
    current = [x, y];
  };
  const lineTo = (x: number, y: number) => {
    if (!current) throw new Error('no current point');
    path += `L${dev(x, y)}`;
    current = [x, y];
  };
  const arc = (cw: boolean) => {
    let a2 = popNum();
    const a1 = popNum();
    const r = popNum();
    const cy = popNum();
    const cx = popNum();
    if (!cw) while (a2 < a1) a2 += 360;
    else while (a2 > a1) a2 -= 360;
    const steps = Math.max(2, Math.ceil(Math.abs(a2 - a1) / 5));
    for (let k = 0; k <= steps; k++) {
      const t = ((a1 + ((a2 - a1) * k) / steps) * Math.PI) / 180;
      const x = cx + r * Math.cos(t);
      const y = cy + r * Math.sin(t);
      if (k === 0 && !current) moveTo(x, y);
      else lineTo(x, y);
    }
  };
  const color = () => `rgb(${gs.color.map((c) => Math.round(c * 255)).join(',')})`;
  const paint = (rule: 'nonzero' | 'evenodd') => {
    shapes.push(`<path d="${path}" fill="${color()}" fill-rule="${rule}"/>`);
    path = '';
    current = null;
    paints++;
  };

  for (const tok of tokens) {
    if (tok.kind === 'num') {
      stack.push(Number(tok.v));
      continue;
    }
    if (tok.kind === 'str') {
      stack.push({ str: tok.v });
      continue;
    }
    if (tok.kind === 'lit') {
      stack.push(tok.v);
      continue;
    }
    switch (tok.v) {
      case 'QFDict':
        stack.push({ dict: true });
        break;
      case 'begin':
        pop();
        break;
      case 'end':
      case 'showpage':
        break;
      case 'gsave':
        saved.push({ ...gs, ctm: [...gs.ctm] as Matrix, color: [...gs.color] as GState['color'] });
        break;
      case 'grestore': {
        const g = saved.pop();
        if (!g) throw new Error('grestore without gsave');
        gs = g;
        break;
      }
      case 'translate': {
        const ty = popNum();
        const tx = popNum();
        gs.ctm = multiply([1, 0, 0, 1, tx, ty], gs.ctm);
        break;
      }
      case 'scale': {
        const sy = popNum();
        const sx = popNum();
        gs.ctm = multiply([sx, 0, 0, sy, 0, 0], gs.ctm);
        break;
      }
      case 'dup': {
        const v = pop();
        stack.push(v, v);
        break;
      }
      case 'pop':
        pop();
        break;
      case 'add':
        stack.push(popNum() + popNum());
        break;
      case 'mul':
        stack.push(popNum() * popNum());
        break;
      case 'div': {
        const b = popNum();
        stack.push(popNum() / b);
        break;
      }
      case 'neg':
        stack.push(-popNum());
        break;
      case 'roll': {
        const j = popNum();
        const n = popNum();
        const items = stack.splice(stack.length - n, n);
        const shift = ((j % n) + n) % n;
        stack.push(...items.slice(n - shift), ...items.slice(0, n - shift));
        break;
      }
      case 'rgb':
      case 'setrgbcolor': {
        const b = popNum();
        const g = popNum();
        const r = popNum();
        gs.color = [r, g, b];
        break;
      }
      case 'm':
      case 'moveto': {
        const y = popNum();
        moveTo(popNum(), y);
        break;
      }
      case 'l':
      case 'lineto': {
        const y = popNum();
        lineTo(popNum(), y);
        break;
      }
      case 'a':
      case 'arc':
        arc(false);
        break;
      case 'an':
      case 'arcn':
        arc(true);
        break;
      case 'z':
      case 'closepath':
        path += 'Z';
        break;
      case 'f':
      case 'fill':
        paint('nonzero');
        break;
      case 'ef':
      case 'eofill':
        paint('evenodd');
        break;
      case 'setlinewidth':
        gs.lineWidth = popNum();
        break;
      case 'stroke': {
        const scale = Math.sqrt(Math.abs(gs.ctm[0] * gs.ctm[3] - gs.ctm[1] * gs.ctm[2]));
        shapes.push(`<path d="${path}" fill="none" stroke="${color()}" stroke-width="${fmt(gs.lineWidth * scale)}"/>`);
        path = '';
        current = null;
        paints++;
        break;
      }
      case 'findfont':
        pop();
        stack.push({ font: true });
        break;
      case 'scalefont':
        popNum();
        break;
      case 'setfont':
        pop();
        break;
      case 'stringwidth': {
        const s = pop();
        if (typeof s !== 'object' || !('str' in s)) throw new Error('stringwidth needs a string');
        stack.push(s.str.length * 0.6, 0); // rough; text is not drawn
        break;
      }
      case 'ashow': {
        const s = pop();
        if (typeof s !== 'object' || !('str' in s)) throw new Error('ashow needs a string');
        popNum();
        popNum();
        break;
      }
      default:
        throw new Error(`unsupported operator "${tok.v}"`);
    }
  }
  if (saved.length) throw new Error('unbalanced gsave/grestore');
  if (stack.length) throw new Error(`stack not empty at end: ${JSON.stringify(stack)}`);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">${shapes.join('')}</svg>`;
  return { svg, width: W, height: H, paints };
}
