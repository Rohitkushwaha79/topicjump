// Normalisation shared by the validator (does this quote exist?) and the content
// script (where is it?). Both must agree, or a "verified" topic could fail to jump.

const FOLD: Record<string, string> = {
  "\u2018": "'", "\u2019": "'", "\u201A": "'", "\u2032": "'",
  "\u201C": '"', "\u201D": '"', "\u201E": '"', "\u2033": '"',
  "\u2010": "-", "\u2011": "-", "\u2012": "-", "\u2013": "-", "\u2014": "-", "\u2212": "-",
  "\u2026": "...",
};
const ZERO_WIDTH = /[\u200B-\u200D\u2060\uFEFF\u00AD]/;

/** Returns normalised text plus, for each output character, its index in the input. */
export function normalizeWithMap(input: string): { text: string; map: number[] } {
  let text = "";
  const map: number[] = [];
  let pendingSpace = -1;
  for (let i = 0; i < input.length; i++) {
    const ch = input[i]!;
    if (ZERO_WIDTH.test(ch)) continue;
    if (/\s/.test(ch)) {
      if (pendingSpace < 0) pendingSpace = i;
      continue;
    }
    if (pendingSpace >= 0) {
      if (text) { text += " "; map.push(pendingSpace); }
      pendingSpace = -1;
    }
    for (const c of (FOLD[ch] ?? ch).toLowerCase()) { text += c; map.push(i); }
  }
  return { text, map };
}

export const normalize = (s: string): string => normalizeWithMap(s).text;
