/**
 * Delimiter and encoding detection for CSV files.
 * Everything here works on a small sample, never on the whole file.
 */

export type CsvEncoding = 'utf8' | 'utf16le' | 'utf16be' | 'windows-1256' | 'latin1';

export const DELIMITERS = [',', ';', '\t', '|'] as const;

const ARABIC_START = 0x0600;
const ARABIC_END = 0x06ff;

/** Decode bytes with the given encoding, tolerating missing ICU data. */
export function decodeBuffer(buf: Buffer, encoding: CsvEncoding): string {
  if (encoding === 'utf16be') {
    const even = buf.length - (buf.length % 2);
    const copy = Buffer.from(buf.subarray(0, even));
    copy.swap16();
    return copy.toString('utf16le');
  }
  if (encoding === 'windows-1256') {
    try {
      return new TextDecoder('windows-1256').decode(buf);
    } catch {
      return buf.toString('latin1');
    }
  }
  if (encoding === 'utf16le') {
    const even = buf.length - (buf.length % 2);
    return buf.subarray(0, even).toString('utf16le');
  }
  if (encoding === 'latin1') {
    return buf.toString('latin1');
  }
  return buf.toString('utf8');
}

function utf8LooksValid(sample: Buffer): boolean {
  // Cut at the last newline so a multi-byte character split by the sample
  // boundary is not reported as invalid.
  let end = sample.length;
  for (let i = sample.length - 1; i >= 0 && i > sample.length - 4096; i--) {
    if (sample[i] === 0x0a) {
      end = i + 1;
      break;
    }
  }
  const slice = sample.subarray(0, end);
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(slice);
    return true;
  } catch {
    return false;
  }
}

function arabicRatio(text: string): number {
  if (!text.length) {
    return 0;
  }
  let arabic = 0;
  let counted = 0;
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0;
    if (code < 0x20) {
      continue;
    }
    counted++;
    if (code >= ARABIC_START && code <= ARABIC_END) {
      arabic++;
    }
  }
  return counted ? arabic / counted : 0;
}

export interface EncodingGuess {
  encoding: CsvEncoding;
  bomBytes: number;
}

/** Guess the encoding of a file from its first bytes. */
export function detectEncoding(head: Buffer): EncodingGuess {
  if (head.length >= 3 && head[0] === 0xef && head[1] === 0xbb && head[2] === 0xbf) {
    return { encoding: 'utf8', bomBytes: 3 };
  }
  if (head.length >= 2 && head[0] === 0xff && head[1] === 0xfe) {
    return { encoding: 'utf16le', bomBytes: 2 };
  }
  if (head.length >= 2 && head[0] === 0xfe && head[1] === 0xff) {
    return { encoding: 'utf16be', bomBytes: 2 };
  }

  const sample = head.subarray(0, Math.min(head.length, 64 * 1024));
  let zeros = 0;
  let oddZeros = 0;
  for (let i = 0; i < sample.length; i++) {
    if (sample[i] === 0) {
      zeros++;
      if (i % 2 === 1) {
        oddZeros++;
      }
    }
  }
  if (zeros > sample.length * 0.2 && oddZeros > zeros * 0.8) {
    return { encoding: 'utf16le', bomBytes: 0 };
  }
  const validUtf8 = utf8LooksValid(sample);
  if (validUtf8) {
    const asUtf8 = decodeBuffer(sample, 'utf8');
    // Windows-1256 Arabic bytes often form valid UTF-8 sequences by accident
    // and land in Latin Extended-A / IPA, which real prose almost never uses.
    if (suspiciousRatio(asUtf8) > 0.08 && arabicRatio(decodeBuffer(sample, 'windows-1256')) > 0.25) {
      return { encoding: 'windows-1256', bomBytes: 0 };
    }
    return { encoding: 'utf8', bomBytes: 0 };
  }
  if (arabicRatio(decodeBuffer(sample, 'windows-1256')) > 0.25) {
    return { encoding: 'windows-1256', bomBytes: 0 };
  }
  return { encoding: 'latin1', bomBytes: 0 };
}

/**
 * Share of characters in ranges that a mis-decoded single-byte file produces:
 * Latin-1 supplement and Latin Extended-A/B plus IPA. Normal UTF-8 prose keeps
 * this close to zero.
 */
function suspiciousRatio(text: string): number {
  if (!text.length) {
    return 0;
  }
  let suspicious = 0;
  let counted = 0;
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0;
    if (code < 0x20) {
      continue;
    }
    counted++;
    if (code >= 0x00a0 && code <= 0x02ff) {
      suspicious++;
    }
  }
  return counted ? suspicious / counted : 0;
}

/** Count fields in one line, honouring double quotes. */
export function countFields(line: string, delimiter: string): number {
  let fields = 1;
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === delimiter && !inQuotes) {
      fields++;
    }
  }
  return fields;
}

export interface DelimiterGuess {
  delimiter: string;
  fields: number;
  confidence: number;
}

/**
 * Pick the delimiter whose field count stays the same across the first lines.
 * A header row defines the expected count; files that are a single column fall
 * back to a comma.
 */
export function detectDelimiter(
  text: string,
  candidates: readonly string[] = DELIMITERS
): DelimiterGuess {
  const lines = text.split(/\r?\n/).filter((line) => line.length > 0).slice(0, 40);
  if (!lines.length) {
    return { delimiter: ',', fields: 1, confidence: 0 };
  }
  let best: DelimiterGuess = { delimiter: ',', fields: 1, confidence: 0 };
  for (const candidate of candidates) {
    const counts = lines.map((line) => countFields(line, candidate));
    const expected = counts[0];
    if (expected < 2) {
      continue;
    }
    const matching = counts.filter((count) => count === expected).length;
    const confidence = matching / counts.length;
    const score = confidence * 1000 + Math.min(expected, 100);
    const bestScore = best.confidence * 1000 + Math.min(best.fields, 100);
    if (score > bestScore) {
      best = { delimiter: candidate, fields: expected, confidence };
    }
  }
  return best;
}
