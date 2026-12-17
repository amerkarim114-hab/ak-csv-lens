import { CsvEncoding } from './sniff';
import { CsvIndex, readPage } from './indexer';

export type ColumnType = 'integer' | 'decimal' | 'date' | 'boolean' | 'text' | 'empty';

export interface ColumnProfile {
  index: number;
  name: string;
  type: ColumnType;
  nonEmpty: number;
  empty: number;
  distinct: number;
  distinctCapped: boolean;
  min: string;
  max: string;
}

const INT = /^-?\d+$/;
const DEC = /^-?\d*[.,]\d+([eE][+-]?\d+)?$/;
const DATE_ISO = /^\d{4}-\d{2}-\d{2}([T ].*)?$/;
const DATE_LOCAL = /^\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4}$/;
const BOOL = /^(true|false|yes|no)$/i;

class ColumnState {
  nonEmpty = 0;
  empty = 0;
  ints = 0;
  decimals = 0;
  dates = 0;
  bools = 0;
  distinctCapped = false;
  readonly seen = new Set<string>();
  minNumber = Number.POSITIVE_INFINITY;
  maxNumber = Number.NEGATIVE_INFINITY;
  minText = '';
  maxText = '';

  constructor(readonly index: number, readonly name: string, private readonly maxDistinct: number) {}

  add(raw: string): void {
    const value = raw.trim();
    if (!value.length) {
      this.empty++;
      return;
    }
    this.nonEmpty++;
    if (!this.distinctCapped) {
      this.seen.add(value);
      if (this.seen.size >= this.maxDistinct) {
        this.distinctCapped = true;
      }
    }
    if (INT.test(value)) {
      this.ints++;
      this.trackNumber(value);
      return;
    }
    if (DEC.test(value)) {
      this.decimals++;
      this.trackNumber(value);
      return;
    }
    if (DATE_ISO.test(value) || DATE_LOCAL.test(value)) {
      this.dates++;
    } else if (BOOL.test(value)) {
      this.bools++;
    }
    this.trackText(value);
  }

  private trackNumber(value: string): void {
    const numeric = Number(value.replace(',', '.'));
    if (Number.isFinite(numeric)) {
      this.minNumber = Math.min(this.minNumber, numeric);
      this.maxNumber = Math.max(this.maxNumber, numeric);
    }
  }

  private trackText(value: string): void {
    if (!this.minText || value < this.minText) {
      this.minText = value;
    }
    if (!this.maxText || value > this.maxText) {
      this.maxText = value;
    }
  }

  finish(): ColumnProfile {
    const numeric = this.ints + this.decimals;
    let type: ColumnType = 'text';
    if (this.nonEmpty === 0) {
      type = 'empty';
    } else if (numeric >= this.nonEmpty * 0.9) {
      type = this.decimals === 0 ? 'integer' : 'decimal';
    } else if (this.dates >= this.nonEmpty * 0.9) {
      type = 'date';
    } else if (this.bools >= this.nonEmpty * 0.9) {
      type = 'boolean';
    }
    let min = '';
    let max = '';
    if (type === 'integer' || type === 'decimal') {
      min = Number.isFinite(this.minNumber) ? String(this.minNumber) : '';
      max = Number.isFinite(this.maxNumber) ? String(this.maxNumber) : '';
    } else {
      min = this.minText;
      max = this.maxText;
    }
    return {
      index: this.index,
      name: this.name,
      type,
      nonEmpty: this.nonEmpty,
      empty: this.empty,
      distinct: this.seen.size,
      distinctCapped: this.distinctCapped,
      min,
      max
    };
  }
}

/** Collects per-column statistics while rows stream past. */
export class ProfileBuilder {
  private readonly states: ColumnState[];

  constructor(header: string[], maxDistinct = 5000) {
    this.states = header.map((name, index) => new ColumnState(index, name, maxDistinct));
  }

  get width(): number {
    return this.states.length;
  }

  addRow(values: string[]): void {
    for (let i = 0; i < this.states.length; i++) {
      this.states[i].add(values[i] ?? '');
    }
  }

  finish(): ColumnProfile[] {
    return this.states.map((state) => state.finish());
  }
}

export interface FileProfile {
  header: string[];
  columns: ColumnProfile[];
  rowsScanned: number;
}

/** Stream the whole file once to profile every column. */
export async function profileFile(
  filePath: string,
  index: CsvIndex,
  encoding: CsvEncoding,
  delimiter: string,
  options: { pageSize?: number; maxDistinct?: number; onProgress?: (rowsDone: number) => void } = {}
): Promise<FileProfile> {
  const pageSize = options.pageSize ?? 2000;
  const maxDistinct = options.maxDistinct ?? 5000;
  const first = await readPage(filePath, index, 0, 1, encoding, delimiter);
  const header = first.rows[0] ?? [];
  const builder = new ProfileBuilder(header, maxDistinct);
  let row = 1;
  while (row < index.rowCount) {
    const page = await readPage(filePath, index, row, pageSize, encoding, delimiter);
    if (!page.rows.length) {
      break;
    }
    for (const values of page.rows) {
      builder.addRow(values);
    }
    row += page.rows.length;
    options.onProgress?.(row);
  }
  return { header, columns: builder.finish(), rowsScanned: Math.max(0, row - 1) };
}
