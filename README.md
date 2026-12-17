<!-- ak-author -->
<p align="center">
  <a href="https://eng-amer-karim.vercel.app"><img src="author.png" width="88" height="88" alt="Eng. Amer Karim"></a><br>
  <a href="https://eng-amer-karim.vercel.app"><b>Eng. Amer Karim</b> — Senior 2027 · One Day or Day One</a>
</p>

---

# CSV Lens — big CSV files, opened instantly

A table view for CSV, TSV and PSV files that never loads the whole file. Open a 500 MB
export and start scrolling in about a second, see Arabic text from Windows-1256 files the
way it was written, and get a profile of every column without opening a notebook.

![A 500 MB CSV open in CSV Lens](docs/preview-500mb.png)

## Why another CSV viewer

The popular CSV extensions fall into two groups: text highlighting (Rainbow CSV) or a
table that parses the entire file into memory (Excel Viewer, Edit csv). Both are fine
until the file is large, or until it is not UTF-8.

CSV Lens is built for those two cases:

- **Big files.** It scans the file once to record the byte offset of every row, then reads
  only the page you are looking at. A 500 MB file with 5.4 million rows indexes in about
  1.5 seconds, and a page of 200 rows comes back in under a millisecond. The file is never
  parsed into memory.
- **Real encodings.** UTF-8 (with or without BOM), UTF-16 LE/BE, Windows-1256 and Latin-1.
  Arabic files written by older Windows systems show as Arabic instead of `ÃãÍãÏ`, and the
  text is laid out right to left inside each cell.
- **Column profile.** Type, filled and empty counts, distinct values, and min/max per
  column, computed from a single streaming pass.

![An Arabic Windows-1256 file](docs/preview-arabic-1256.png)

## Using it

- Right-click a `.csv`, `.tsv` or `.psv` file in the Explorer and choose **CSV Lens: Open Table Preview**,
  or run the command from the palette.
- **Open Table Preview to the Side** keeps your text editor on the left and the table on the right.
- Move between pages with the arrows, type a row number to jump, or filter the current page.
- **Profile columns** scans the file and lists the statistics for every column. Files under
  50,000 rows are profiled automatically when they open.
- Click any cell to copy its value.
- **Copy Column Profile as Markdown** puts the whole profile on the clipboard as a table,
  ready to paste into a report.

![Small file with an automatic profile](docs/preview-small.png)

## Settings

| Setting | Default | What it does |
| --- | --- | --- |
| `csvLens.pageSize` | `200` | Rows loaded per page (25–5000). |
| `csvLens.maxDistinct` | `5000` | Stop counting distinct values per column after this many. |
| `csvLens.delimiter` | `auto` | `,` `;` `TAB` `|` or auto-detect from the first lines. |
| `csvLens.encoding` | `auto` | Auto-detect, or force UTF-8, UTF-16 LE, Windows-1256, Latin-1. |

## Measured on a real file

Test machine: this project's CI container, Node 22, VS Code 1.112.

| File | Size | Rows | Index | Page (200 rows) | Full profile |
| --- | --- | --- | --- | --- | --- |
| `big-500mb.csv` | 500.1 MB | 5,420,000 | 1.5 s | 2.6 ms | 22.1 s |
| `arabic-cp1256.csv` (Windows-1256, `;`) | 818 KB | 20,000 | 32 ms | 3.6 ms | under 1 s |
| `utf16.tsv` (UTF-16 LE, tabs) | 214 KB | 5,000 | 19 ms | 0.9 ms | under 1 s |

Opening the 500 MB file inside VS Code, from the command to a rendered table, took 2.6
seconds of indexing plus one page read.

## How it works

1. The first 64 KB are decoded and scored to pick the encoding and the delimiter.
2. A single streaming pass records the byte offset of every row. Newlines inside quoted
   fields do not start a new row, so multi-line values stay whole.
3. Each page is read by seeking to the offset of its first row and parsing only that slice.
4. The profile walks the same pages once and keeps counters per column.

## Development

```console
npm install
npm run compile
npm run test:unit        # engine tests, no VS Code needed
npm run test:integration # real VS Code host, opens a 500 MB fixture
npm run package
```

The fixtures are generated, not committed: `node test-fixtures/gen.js` writes a 500 MB CSV,
a Windows-1256 Arabic CSV and a UTF-16 TSV into `test-fixtures/`.

## License

MIT © Eng. Amer Karim
