import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { CsvIndex, buildIndex, readPage } from '../csv/indexer';
import { CsvEncoding, decodeBuffer, detectDelimiter, detectEncoding } from '../csv/sniff';
import { FileProfile, profileFile } from '../csv/profile';

interface TableMeta {
  fileName: string;
  sizeBytes: number;
  rowCount: number;
  columnCount: number;
  encoding: CsvEncoding;
  delimiter: string;
  indexMs: number;
  pageSize: number;
  header: string[];
}

type WebviewMessage =
  | { type: 'ready' }
  | { type: 'page'; start: number }
  | { type: 'profile' }
  | { type: 'copy'; text: string }
  | { type: 'reveal'; line: number };

const ENCODING_LABEL: Record<CsvEncoding, string> = {
  utf8: 'UTF-8',
  utf16le: 'UTF-16 LE',
  utf16be: 'UTF-16 BE',
  'windows-1256': 'Windows-1256',
  latin1: 'Latin-1'
};

export class CsvPanel {
  private static readonly open = new Map<string, CsvPanel>();
  private readonly panel: vscode.WebviewPanel;
  private index?: CsvIndex;
  private encoding: CsvEncoding = 'utf8';
  private delimiter = ',';
  private header: string[] = [];
  private profile?: FileProfile;
  private disposed = false;

  private constructor(
    private readonly extensionUri: vscode.Uri,
    private readonly filePath: string,
    viewColumn: vscode.ViewColumn
  ) {
    const fileName = path.basename(filePath);
    this.panel = vscode.window.createWebviewPanel('csvLens.preview', `CSV: ${fileName}`, viewColumn, {
      enableScripts: true,
      retainContextWhenHidden: true,
      localResourceRoots: [vscode.Uri.joinPath(extensionUri, 'media')]
    });
    this.panel.onDidDispose(() => {
      this.disposed = true;
      CsvPanel.open.delete(this.filePath);
    });
    this.panel.webview.onDidReceiveMessage((message: WebviewMessage) => {
      void this.handle(message);
    });
    this.panel.webview.html = this.html();
  }

  static show(extensionUri: vscode.Uri, filePath: string, viewColumn = vscode.ViewColumn.Active): void {
    const existing = CsvPanel.open.get(filePath);
    if (existing) {
      existing.panel.reveal(viewColumn);
      return;
    }
    const panel = new CsvPanel(extensionUri, filePath, viewColumn);
    CsvPanel.open.set(filePath, panel);
    void panel.load();
  }

  private get pageSize(): number {
    const configured = vscode.workspace.getConfiguration('csvLens').get<number>('pageSize', 200);
    return Math.max(25, Math.min(5000, configured));
  }

  private async load(): Promise<void> {
    const stat = await fs.promises.stat(this.filePath);
    if (stat.size === 0) {
      this.post({ type: 'error', message: 'This file is empty.' });
      return;
    }
    const settings = vscode.workspace.getConfiguration('csvLens');
    const head = Buffer.alloc(Math.min(stat.size, 64 * 1024));
    const handle = await fs.promises.open(this.filePath, 'r');
    try {
      await handle.read(head, 0, head.length, 0);
    } finally {
      await handle.close();
    }

    const forcedEncoding = settings.get<string>('encoding', 'auto');
    const detected = detectEncoding(head);
    this.encoding = forcedEncoding === 'auto' ? detected.encoding : (forcedEncoding as CsvEncoding);

    const sample = decodeBuffer(head, this.encoding);
    const forcedDelimiter = settings.get<string>('delimiter', 'auto');
    const guess = detectDelimiter(sample);
    this.delimiter = forcedDelimiter === 'auto' ? guess.delimiter : forcedDelimiter;

    await vscode.window.withProgress(
      {
        location: vscode.ProgressLocation.Notification,
        title: `CSV Lens: indexing ${path.basename(this.filePath)}`,
        cancellable: false
      },
      async (progress) => {
        progress.report({ message: 'reading row offsets' });
        this.index = await buildIndex(this.filePath, this.encoding, detected.bomBytes);
      }
    );

    const built = this.index;
    if (!built) {
      return;
    }
    const first = await readPage(this.filePath, built, 0, 1, this.encoding, this.delimiter);
    this.header = first.rows[0] ?? [];
    await this.sendPage(0);
    if (built.rowCount <= 50000) {
      // Small files can be profiled straight away; big ones wait for the button.
      await this.sendProfile();
    }
  }

  private meta(): TableMeta {
    return {
      fileName: path.basename(this.filePath),
      sizeBytes: this.index?.sizeBytes ?? 0,
      rowCount: Math.max(0, (this.index?.rowCount ?? 0) - 1),
      columnCount: this.header.length,
      encoding: this.encoding,
      delimiter: this.delimiter,
      indexMs: this.index?.buildMs ?? 0,
      pageSize: this.pageSize,
      header: this.header
    };
  }

  private async sendPage(startRow: number): Promise<void> {
    if (!this.index || this.disposed) {
      return;
    }
    const dataRow = Math.max(0, startRow);
    const page = await readPage(this.filePath, this.index, dataRow + 1, this.pageSize, this.encoding, this.delimiter);
    this.post({
      type: 'page',
      meta: this.meta(),
      startRow: dataRow,
      rows: page.rows,
      encodingLabel: ENCODING_LABEL[this.encoding],
      delimiterLabel: this.delimiter === '\t' ? 'TAB' : this.delimiter
    });
  }

  private async sendProfile(): Promise<void> {
    if (!this.index) {
      return;
    }
    if (!this.profile) {
      this.profile = await vscode.window.withProgress(
        {
          location: vscode.ProgressLocation.Notification,
          title: 'CSV Lens: profiling every column',
          cancellable: false
        },
        async (progress) => {
          const maxDistinct = vscode.workspace.getConfiguration('csvLens').get<number>('maxDistinct', 5000);
          return profileFile(this.filePath, this.index!, this.encoding, this.delimiter, {
            maxDistinct,
            onProgress: (rows) => progress.report({ message: `${rows.toLocaleString()} rows` })
          });
        }
      );
    }
    this.post({ type: 'profile', profile: this.profile });
  }

  private async handle(message: WebviewMessage): Promise<void> {
    switch (message.type) {
      case 'ready':
        await this.sendPage(0);
        break;
      case 'page':
        await this.sendPage(message.start);
        break;
      case 'profile':
        await this.sendProfile();
        break;
      case 'copy':
        await vscode.env.clipboard.writeText(message.text);
        vscode.window.setStatusBarMessage('CSV Lens: copied', 2000);
        break;
      case 'reveal':
        await this.revealInEditor(message.line);
        break;
    }
  }

  private async revealInEditor(rowIndex: number): Promise<void> {
    const document = await vscode.workspace.openTextDocument(this.filePath);
    const editor = await vscode.window.showTextDocument(document, { viewColumn: vscode.ViewColumn.Beside, preview: true });
    const position = new vscode.Position(Math.max(0, rowIndex), 0);
    editor.selection = new vscode.Selection(position, position);
    editor.revealRange(new vscode.Range(position, position), vscode.TextEditorRevealType.InCenter);
  }

  private post(message: unknown): void {
    if (!this.disposed) {
      void this.panel.webview.postMessage(message);
    }
  }

  dispose(): void {
    this.panel.dispose();
  }

  private html(): string {
    const nonce = Array.from({ length: 32 }, () => Math.floor(Math.random() * 36).toString(36)).join('');
    const iconUri = this.panel.webview.asWebviewUri(vscode.Uri.joinPath(this.extensionUri, 'media', 'ak-icon-128.png'));
    return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src ${this.panel.webview.cspSource}; style-src 'unsafe-inline'; script-src 'nonce-${nonce}';" />
<style>
  :root { color-scheme: light dark; }
  body { font-family: var(--vscode-font-family); font-size: 12px; margin: 0; padding: 0; color: var(--vscode-foreground); }
  header { display: flex; align-items: center; gap: 12px; padding: 8px 12px; border-bottom: 1px solid var(--vscode-panel-border); position: sticky; top: 0; background: var(--vscode-editor-background); z-index: 3; flex-wrap: wrap; }
  header img { width: 22px; height: 22px; }
  .title { font-weight: 600; }
  .chips { display: flex; gap: 6px; flex-wrap: wrap; }
  .chip { border: 1px solid var(--vscode-panel-border); border-radius: 10px; padding: 1px 8px; opacity: .85; }
  .chip b { font-weight: 600; }
  .toolbar { display: flex; gap: 6px; align-items: center; padding: 6px 12px; border-bottom: 1px solid var(--vscode-panel-border); position: sticky; top: 41px; background: var(--vscode-editor-background); z-index: 2; flex-wrap: wrap; }
  button { background: var(--vscode-button-secondaryBackground); color: var(--vscode-button-secondaryForeground); border: none; border-radius: 3px; padding: 3px 8px; cursor: pointer; font-size: 12px; }
  button:hover { background: var(--vscode-button-secondaryHoverBackground); }
  button.primary { background: var(--vscode-button-background); color: var(--vscode-button-foreground); }
  input[type=text], input[type=number], select { background: var(--vscode-input-background); color: var(--vscode-input-foreground); border: 1px solid var(--vscode-input-border, transparent); border-radius: 3px; padding: 3px 6px; font-size: 12px; }
  .wrap { overflow: auto; max-height: calc(100vh - 92px); }
  table { border-collapse: collapse; width: max-content; min-width: 100%; }
  th, td { border-right: 1px solid var(--vscode-panel-border); border-bottom: 1px solid var(--vscode-panel-border); padding: 2px 8px; text-align: left; white-space: pre; max-width: 420px; overflow: hidden; text-overflow: ellipsis; }
  thead th { position: sticky; top: 0; background: var(--vscode-editorWidget-background); z-index: 1; }
  thead th .type { display: block; font-weight: 400; opacity: .6; font-size: 10px; }
  td.num { text-align: right; font-variant-numeric: tabular-nums; }
  td.rowno { color: var(--vscode-descriptionForeground); text-align: right; user-select: none; }
  tbody tr:nth-child(even) { background: color-mix(in srgb, var(--vscode-editor-foreground) 4%, transparent); }
  tbody td { cursor: copy; }
  .status { margin-left: auto; opacity: .7; }
  #profile { padding: 8px 12px; border-bottom: 1px solid var(--vscode-panel-border); display: none; overflow-x: auto; }
  #profile table { width: 100%; }
  #profile td, #profile th { white-space: nowrap; }
  .err { padding: 16px; color: var(--vscode-errorForeground); }
</style>
</head>
<body>
<header>
  <img src="${iconUri}" alt="AK" />
  <span class="title" id="fileName">Loading…</span>
  <span class="chips" id="chips"></span>
  <span class="status" id="status"></span>
</header>
<div class="toolbar">
  <button id="first" title="First page">⏮</button>
  <button id="prev" title="Previous page">◀</button>
  <button id="next" title="Next page">▶</button>
  <button id="last" title="Last page">⏭</button>
  <label>Row <input type="number" id="goto" min="1" value="1" style="width:90px" /></label>
  <button id="goBtn">Go</button>
  <input type="text" id="filter" placeholder="Filter this page…" style="width:180px" />
  <button id="profileBtn" class="primary">Profile columns</button>
  <span id="pageInfo"></span>
</div>
<div id="profile"></div>
<div class="wrap"><table id="grid"><thead></thead><tbody></tbody></table></div>
<script nonce="${nonce}">
const vscode = acquireVsCodeApi();
let state = { meta: null, startRow: 0, rows: [], filter: '' };
const el = (id) => document.getElementById(id);

function fmtBytes(n) {
  if (n < 1024) return n + ' B';
  if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB';
  if (n < 1024 * 1024 * 1024) return (n / 1048576).toFixed(1) + ' MB';
  return (n / 1073741824).toFixed(2) + ' GB';
}

function renderChips() {
  const m = state.meta;
  if (!m) return;
  const chips = [
    ['rows', (m.rowCount).toLocaleString()],
    ['cols', m.columnCount],
    ['size', fmtBytes(m.sizeBytes)],
    ['encoding', state.encodingLabel || m.encoding],
    ['delimiter', JSON.stringify(state.delimiterLabel || m.delimiter)],
    ['indexed in', m.indexMs + ' ms']
  ];
  el('chips').textContent = '';
  for (const [label, value] of chips) {
    const span = document.createElement('span');
    span.className = 'chip';
    const b = document.createElement('b');
    b.textContent = String(value);
    span.append(label + ' ', b);
    el('chips').append(span);
  }
}

function renderGrid() {
  const m = state.meta;
  if (!m) return;
  const head = el('grid').querySelector('thead');
  head.textContent = '';
  const hr = document.createElement('tr');
  const corner = document.createElement('th');
  corner.textContent = '#';
  hr.append(corner);
  m.header.forEach((name) => {
    const th = document.createElement('th');
    th.textContent = name || '(unnamed)';
    hr.append(th);
  });
  head.append(hr);

  const body = el('grid').querySelector('tbody');
  body.textContent = '';
  const needle = state.filter.trim().toLowerCase();
  let shown = 0;
  state.rows.forEach((row, i) => {
    if (needle) {
      const hit = row.some((cell) => (cell || '').toLowerCase().includes(needle));
      if (!hit) return;
    }
    shown++;
    const tr = document.createElement('tr');
    const indexCell = document.createElement('td');
    indexCell.className = 'rowno';
    indexCell.textContent = String(state.startRow + i + 1);
    tr.append(indexCell);
    for (let c = 0; c < m.header.length; c++) {
      const td = document.createElement('td');
      const value = row[c] ?? '';
      td.textContent = value;
      td.dir = 'auto';
      if (/^-?\\d+(\\.\\d+)?$/.test(value.trim())) td.classList.add('num');
      td.title = value;
      td.addEventListener('click', () => vscode.postMessage({ type: 'copy', text: value }));
      tr.append(td);
    }
    body.append(tr);
  });
  const total = m.rowCount;
  const first = total === 0 ? 0 : state.startRow + 1;
  const lastShown = state.startRow + state.rows.length;
  el('pageInfo').textContent = 'rows ' + first.toLocaleString() + '–' + lastShown.toLocaleString() + ' of ' + total.toLocaleString() + (needle ? ' · ' + shown + ' match' : '');
  el('status').textContent = '';
}

function renderProfile(profile) {
  const box = el('profile');
  box.textContent = '';
  if (!profile) { box.style.display = 'none'; return; }
  const table = document.createElement('table');
  const head = document.createElement('tr');
  for (const label of ['Column', 'Type', 'Filled', 'Empty', 'Distinct', 'Min', 'Max']) {
    const th = document.createElement('th');
    th.textContent = label;
    head.append(th);
  }
  table.append(head);
  for (const column of profile.columns) {
    const tr = document.createElement('tr');
    const values = [column.name, column.type, column.nonEmpty.toLocaleString(), column.empty.toLocaleString(),
      column.distinct.toLocaleString() + (column.distinctCapped ? '+' : ''), column.min, column.max];
    for (const value of values) {
      const td = document.createElement('td');
      td.textContent = value;
      tr.append(td);
    }
    table.append(tr);
  }
  box.append(table);
  box.style.display = 'block';
}

el('first').addEventListener('click', () => vscode.postMessage({ type: 'page', start: 0 }));
el('prev').addEventListener('click', () => vscode.postMessage({ type: 'page', start: Math.max(0, state.startRow - state.meta.pageSize) }));
el('next').addEventListener('click', () => vscode.postMessage({ type: 'page', start: state.startRow + state.meta.pageSize }));
el('last').addEventListener('click', () => {
  const size = state.meta.pageSize;
  const total = state.meta.rowCount;
  vscode.postMessage({ type: 'page', start: Math.max(0, Math.floor((total - 1) / size) * size) });
});
el('goBtn').addEventListener('click', () => {
  const target = Math.max(1, Number(el('goto').value) || 1);
  vscode.postMessage({ type: 'page', start: target - 1 });
});
el('filter').addEventListener('input', (event) => {
  state.filter = event.target.value;
  renderGrid();
});
el('profileBtn').addEventListener('click', () => {
  el('status').textContent = 'profiling…';
  vscode.postMessage({ type: 'profile' });
});

window.addEventListener('message', (event) => {
  const message = event.data;
  if (message.type === 'page') {
    state.meta = message.meta;
    state.startRow = message.startRow;
    state.rows = message.rows;
    state.encodingLabel = message.encodingLabel;
    state.delimiterLabel = message.delimiterLabel;
    el('fileName').textContent = message.meta.fileName;
    el('goto').value = String(message.startRow + 1);
    renderChips();
    renderGrid();
  } else if (message.type === 'profile') {
    el('status').textContent = '';
    renderProfile(message.profile);
  } else if (message.type === 'error') {
    document.body.textContent = message.message;
  }
});

vscode.postMessage({ type: 'ready' });
</script>
</body>
</html>`;
  }
}
