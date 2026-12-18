// A PDF has no paragraphs or headings, only pieces of text at positions on a page.
// This groups those pieces into blocks like the ones a web page provides.

export interface Piece { str: string; x: number; y: number; width: number; size: number; rotated: boolean }
export interface PdfPage { height: number; pieces: Piece[] }

/** One piece inside a block. `dropHyphen`: its last character only marks a word broken across lines. */
export interface Part { page: number; piece: number; spaceAfter: boolean; dropHyphen: boolean }
export interface Paragraph { tag: string; parts: Part[] }

interface Line { page: number; parts: Part[]; text: string; x0: number; x1: number; y: number; size: number; level: number; edge: boolean }

const MAX_BLOCK = 1500;
const NUMBERED = /^(\d{1,2}(?:\.\d{1,2}){0,3}|[A-Z](?:\.\d{1,2}){1,3})\.?\s+[A-Z][^.]{2,70}$/;
const NAMED = /^(abstract|introduction|background|related work|discussion|conclusions?|references|acknowledge?ments?|appendix)$/i;
const BULLET = /^([•‣▪●◦∗*–-]|\(?\d{1,2}[.)]|\[\d+\])\s/;
const ENDS_SENTENCE = /[.!?:]["'”’)\]]*$/;

function linesOf(pages: PdfPage[]): Line[] {
  const lines: Line[] = [];
  pages.forEach((page, p) => {
    let line: Line | null = null;
    let last: Piece | null = null;
    let blankBetween = false;
    page.pieces.forEach((piece, i) => {
      if (piece.rotated) return;
      if (!piece.str.trim()) { blankBetween = true; return; }
      const sameLine = line && last && Math.abs(piece.y - line.y) < 0.6 * Math.max(piece.size, line.size) && piece.x > last.x + last.width - 2 * piece.size;
      const part: Part = { page: p, piece: i, spaceAfter: false, dropHyphen: false };
      if (sameLine && line && last) {
        const gap = piece.x - (last.x + last.width);
        if ((blankBetween || gap > 0.2 * piece.size) && !/\s$/.test(last.str) && !/^\s/.test(piece.str)) {
          line.parts.at(-1)!.spaceAfter = true;
          line.text += " ";
        }
        line.parts.push(part);
        line.text += piece.str;
        line.x1 = Math.max(line.x1, piece.x + piece.width);
        // A line that starts with a small raised mark takes the size and position of its main text.
        if (piece.size > line.size) { line.size = piece.size; line.y = piece.y; }
      } else {
        line = {
          page: p, parts: [part], text: piece.str, x0: piece.x, x1: piece.x + piece.width, y: piece.y, size: piece.size, level: 0,
          edge: false,
        };
        lines.push(line);
      }
      last = piece;
      blankBetween = false;
    });
  });
  for (const l of lines) {
    l.text = l.text.trim();
    const at = l.y / pages[l.page]!.height;
    l.edge = at < 0.1 || at > 0.9;
  }
  return lines;
}

/** Running headers, footers and page numbers are repeated at the edge of the page. */
function withoutRunningText(lines: Line[]): Line[] {
  const key = (l: Line) => `${l.text.replace(/\d+/g, "#")}@${Math.round(l.y / 4)}`;
  const seen = new Map<string, Set<number>>();
  for (const l of lines) if (l.edge) seen.set(key(l), (seen.get(key(l)) ?? new Set()).add(l.page));
  return lines.filter((l) => !l.edge || !(/^[\divxlc]{1,5}$/i.test(l.text) || seen.get(key(l))!.size >= 3));
}

function mostCommon(values: [number, number][]): number {
  const totals = new Map<number, number>();
  for (const [value, weight] of values) totals.set(value, (totals.get(value) ?? 0) + weight);
  return [...totals].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 0;
}

export function toParagraphs(pages: PdfPage[]): Paragraph[] {
  const lines = withoutRunningText(linesOf(pages));
  const body = mostCommon(lines.map((l) => [Math.round(l.size * 2) / 2, l.text.length])) || 10;
  const spacing = mostCommon(lines.slice(1).flatMap((l, i): [number, number][] => {
    const gap = (lines[i]!.y - l.y) / l.size;
    return l.page === lines[i]!.page && gap > 0.8 && gap < 2.3 ? [[Math.round(gap * 10) / 10, l.text.length]] : [];
  })) || 1.2;

  for (const l of lines) {
    const numbered = NUMBERED.exec(l.text);
    if (l.size >= 1.15 * body && l.text.length < 150 && /\p{L}{2}/u.test(l.text)) l.level = l.size >= 1.6 * body ? 1 : 2;
    if (numbered && l.size >= 0.95 * body) l.level = Math.min(4, 2 + (numbered[1]!.match(/\./g)?.length ?? 0));
    else if (NAMED.test(l.text)) l.level = 2;
  }

  const out: { paragraph: Paragraph; length: number; right: number; last: Line }[] = [];
  for (const line of lines) {
    const open = out.at(-1);
    if (!open || startsNew(open, line, spacing)) {
      out.push({ paragraph: { tag: line.level ? `h${line.level}` : "p", parts: [...line.parts] }, length: line.text.length, right: line.x1, last: line });
      continue;
    }
    const join = open.paragraph.parts.at(-1)!;
    if (/\p{L}[-\u00AD]$/u.test(open.last.text) && /^\p{Ll}/u.test(line.text)) join.dropHyphen = true;
    else join.spaceAfter = true;
    open.paragraph.parts.push(...line.parts);
    open.length += line.text.length;
    open.right = line.page === open.last.page && line.y < open.last.y ? Math.max(open.right, line.x1) : line.x1;
    open.last = line;
  }
  return out.map((o) => o.paragraph);
}

function startsNew(open: { length: number; right: number; last: Line }, line: Line, spacing: number): boolean {
  const prev = open.last;
  const ended = ENDS_SENTENCE.test(prev.text);
  if (line.level !== prev.level) return true;
  if (Math.abs(line.size - prev.size) > 0.1 * prev.size) return true;
  if (BULLET.test(line.text)) return true;
  if (open.length > MAX_BLOCK && ended) return true;
  const drop = prev.y - line.y;
  if (line.page !== prev.page || drop < 0) return ended || !/^\p{Ll}/u.test(line.text); // next column or page
  if (drop > 1.3 * spacing * line.size) return true;
  if (ended && prev.x1 < open.right - 2 * line.size) return true; // the previous line stopped short
  return ended && line.x0 > prev.x0 + 0.8 * line.size; // first-line indent
}
