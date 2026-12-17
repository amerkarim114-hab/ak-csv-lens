import * as fs from 'fs';
import { CsvEncoding, decodeBuffer as decode } from './sniff';

export interface CsvIndex {
  rowOffsets: Float64Array;
  rowCount: number;
  sizeBytes: number;
  buildMs: number;
}

class OffsetStore {
  private buf = new Float64Array(4096);
  private length = 0;

  push(value: number): void {
    if (this.length === this.buf.length) {
      const next = new Float64Array(this.buf.length * 2);
      next.set(this.buf);
      this.buf = next;
    }
    this.buf[this.length++] = value;
  }

  result(): Float64Array {
    return this.buf.slice(0, this.length);
  }
}

function isWide(encoding: CsvEncoding): boolean {
  return encoding === 'utf16le' || encoding === 'utf16be';
}

/**
 * Build an index of byte offsets, one per row, by streaming the file once.
 * Only newlines outside quoted fields count as row breaks, so a quoted field
 * that contains a line break stays part of its row.
 */
export async function buildIndex(
  filePath: string,
  encoding: CsvEncoding,
  bomBytes: number,
  chunkSize = 4 * 1024 * 1024
): Promise<CsvIndex> {
  const startedAt = Date.now();
  const handle = await fs.promises.open(filePath, 'r');
  try {
    const stat = await handle.stat();
    const size = stat.size;
    const offsets = new OffsetStore();
    offsets.push(bomBytes);
    let inQuotes = false;
    let position = bomBytes;
    const wide = isWide(encoding);
    const step = wide ? 2 : 1;
    const buffer = Buffer.allocUnsafe(chunkSize + 1);

    while (position < size) {
      const room = size - position;
      const toRead = wide ? Math.min(chunkSize - (chunkSize % 2), room) : Math.min(chunkSize, room);
      const { bytesRead } = await handle.read(buffer, 0, toRead, position);
      if (bytesRead <= 0) {
        break;
      }
      const limit = wide ? bytesRead - (bytesRead % 2) : bytesRead;
      for (let i = 0; i + step <= limit; i += step) {
        const first = buffer[i];
        const second = wide ? buffer[i + 1] : 0;
        let isQuote = false;
        let isNewline = false;
        if (encoding === 'utf16be') {
          isQuote = first === 0x00 && second === 0x22;
          isNewline = first === 0x00 && second === 0x0a;
        } else if (wide) {
          isQuote = first === 0x22 && second === 0x00;
          isNewline = first === 0x0a && second === 0x00;
        } else {
          isQuote = first === 0x22;
          isNewline = first === 0x0a;
        }
        if (isQuote) {
          inQuotes = !inQuotes;
        } else if (isNewline && !inQuotes) {
          const next = position + i + step;
          if (next < size) {
            offsets.push(next);
          }
        }
      }
      position += limit;
      if (limit < bytesRead) {
        // A trailing half character can only happen at end of file.
        break;
      }
    }

    const rowOffsets = offsets.result();
    let rowCount = rowOffsets.length;
    if (size === 0) {
      rowCount = 0;
    } else if (rowCount > 0 && rowOffsets[rowCount - 1] >= size) {
      // A trailing newline produces an empty final row; drop it.
      rowCount--;
    }
    return {
      rowOffsets: rowOffsets.subarray(0, rowCount),
      rowCount,
      sizeBytes: size,
      buildMs: Date.now() - startedAt
    };
  } finally {
    await handle.close();
  }
}

/** Parse a block of decoded text into rows, honouring quotes and CRLF. */
export function parseRows(text: string, delimiter: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }
    if (ch === '"') {
      inQuotes = true;
    } else if (ch === delimiter) {
      row.push(field);
      field = '';
    } else if (ch === '\n') {
      row.push(field);
      field = '';
      rows.push(row);
      row = [];
    } else if (ch === '\r') {
      // line ending, not content
    } else {
      field += ch;
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

export interface RowPage {
  startRow: number;
  rows: string[][];
}

/** Read one page of rows using the row index, without loading the whole file. */
export async function readPage(
  filePath: string,
  index: CsvIndex,
  startRow: number,
  count: number,
  encoding: CsvEncoding,
  delimiter: string,
  maxBytes = 16 * 1024 * 1024
): Promise<RowPage> {
  if (index.rowCount === 0) {
    return { startRow: 0, rows: [] };
  }
  const from = Math.max(0, Math.min(startRow, index.rowCount - 1));
  let to = Math.min(from + count, index.rowCount);
  let startOffset = index.rowOffsets[from];
  let endOffset = to < index.rowCount ? index.rowOffsets[to] : index.sizeBytes;
  while (endOffset - startOffset > maxBytes && to > from + 1) {
    to--;
    endOffset = index.rowOffsets[to];
  }
  const length = Math.max(0, endOffset - startOffset);
  const buffer = Buffer.allocUnsafe(length);
  const handle = await fs.promises.open(filePath, 'r');
  try {
    let read = 0;
    while (read < length) {
      const { bytesRead } = await handle.read(buffer, read, length - read, startOffset + read);
      if (bytesRead <= 0) {
        break;
      }
      read += bytesRead;
    }
    const text = decode(buffer.subarray(0, read), encoding);
    return { startRow: from, rows: parseRows(text, delimiter) };
  } finally {
    await handle.close();
  }
}
