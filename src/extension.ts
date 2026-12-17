import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { buildIndex, readPage } from './csv/indexer';
import { decodeBuffer, detectDelimiter, detectEncoding } from './csv/sniff';
import { profileFile } from './csv/profile';
import { CsvPanel } from './panels/csvPanel';

const CSV_EXTENSIONS = ['.csv', '.tsv', '.psv'];

function isCsvFile(uri: vscode.Uri | undefined): boolean {
  if (!uri || uri.scheme !== 'file') {
    return false;
  }
  return CSV_EXTENSIONS.includes(path.extname(uri.fsPath).toLowerCase());
}

async function pickFile(uri?: vscode.Uri): Promise<string | undefined> {
  if (isCsvFile(uri)) {
    return uri!.fsPath;
  }
  const active = vscode.window.activeTextEditor?.document.uri;
  if (isCsvFile(active)) {
    return active!.fsPath;
  }
  const picked = await vscode.window.showOpenDialog({
    canSelectMany: false,
    openLabel: 'Open table preview',
    filters: { 'Delimited text': ['csv', 'tsv', 'psv', 'txt'] }
  });
  return picked?.[0]?.fsPath;
}

async function openPreview(extensionUri: vscode.Uri, uri: vscode.Uri | undefined, viewColumn: vscode.ViewColumn): Promise<void> {
  const filePath = await pickFile(uri);
  if (!filePath) {
    return;
  }
  CsvPanel.show(extensionUri, filePath, viewColumn);
}

async function copyProfile(extensionUri: vscode.Uri, uri: vscode.Uri | undefined): Promise<void> {
  const filePath = await pickFile(uri);
  if (!filePath) {
    return;
  }
  const stat = await fs.promises.stat(filePath);
  if (!stat.size) {
    void vscode.window.showWarningMessage('CSV Lens: that file is empty.');
    return;
  }
  const head = Buffer.alloc(Math.min(stat.size, 64 * 1024));
  const handle = await fs.promises.open(filePath, 'r');
  try {
    await handle.read(head, 0, head.length, 0);
  } finally {
    await handle.close();
  }
  const settings = vscode.workspace.getConfiguration('csvLens');
  const detected = detectEncoding(head);
  const encoding = settings.get<string>('encoding', 'auto') === 'auto'
    ? detected.encoding
    : (settings.get<string>('encoding', 'auto') as typeof detected.encoding);
  const delimiterSetting = settings.get<string>('delimiter', 'auto');
  const delimiter = delimiterSetting === 'auto'
    ? detectDelimiter(decodeBuffer(head, encoding)).delimiter
    : delimiterSetting;

  const markdown = await vscode.window.withProgress(
    { location: vscode.ProgressLocation.Notification, title: 'CSV Lens: profiling columns', cancellable: false },
    async () => {
      const index = await buildIndex(filePath, encoding, detected.bomBytes);
      const first = await readPage(filePath, index, 0, 1, encoding, delimiter);
      const header = first.rows[0] ?? [];
      const profile = await profileFile(filePath, index, encoding, delimiter, {
        maxDistinct: settings.get<number>('maxDistinct', 5000)
      });
      const lines: string[] = [];
      lines.push(`**${path.basename(filePath)}** — ${(index.rowCount - 1).toLocaleString()} rows × ${header.length} columns, ${(index.sizeBytes / 1048576).toFixed(1)} MB, encoding ${encoding}, delimiter "${delimiter === '\t' ? 'TAB' : delimiter}"`);
      lines.push('');
      lines.push('| Column | Type | Filled | Empty | Distinct | Min | Max |');
      lines.push('| --- | --- | ---: | ---: | ---: | --- | --- |');
      for (const column of profile.columns) {
        const distinct = column.distinct.toLocaleString() + (column.distinctCapped ? '+' : '');
        lines.push(`| ${column.name} | ${column.type} | ${column.nonEmpty.toLocaleString()} | ${column.empty.toLocaleString()} | ${distinct} | ${column.min} | ${column.max} |`);
      }
      return lines.join('\n');
    }
  );
  await vscode.env.clipboard.writeText(markdown);
  void vscode.window.showInformationMessage('CSV Lens: column profile copied as Markdown.');
  void extensionUri;
}

export function activate(context: vscode.ExtensionContext): void {
  context.subscriptions.push(
    vscode.commands.registerCommand('csvLens.openPreview', (uri?: vscode.Uri) =>
      openPreview(context.extensionUri, uri, vscode.ViewColumn.Active)
    ),
    vscode.commands.registerCommand('csvLens.openPreviewToSide', (uri?: vscode.Uri) =>
      openPreview(context.extensionUri, uri, vscode.ViewColumn.Beside)
    ),
    vscode.commands.registerCommand('csvLens.copyProfile', (uri?: vscode.Uri) =>
      copyProfile(context.extensionUri, uri)
    )
  );
}

export function deactivate(): void {
  // Panels dispose themselves through their own onDidDispose handlers.
}
