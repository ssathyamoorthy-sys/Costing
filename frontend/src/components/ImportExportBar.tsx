import { useRef, useState, type ReactNode } from 'react';
import { errorMessage, openBinary, uploadFile } from '../api';
import { count } from '../lib/format';
import { Alert } from './Alert';

interface ImportResult {
  created?: number;
  updated?: number;
  ratesAdded?: number;
  totalRows?: number;
  warnings?: string[];
}

export function ImportExportBar({
  exportUrl,
  exportFilename,
  importUrl,
  canExport,
  canImport,
  onImported,
  children,
}: {
  exportUrl: string;
  exportFilename: string;
  importUrl: string;
  canExport: boolean;
  canImport: boolean;
  onImported: () => void;
  // The page's own search box and filters, which sit on the same line.
  children?: ReactNode;
}) {
  const fileRef = useRef<HTMLInputElement>(null);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<ImportResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [exporting, setExporting] = useState(false);

  async function handleFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setBusy(true);
    setError(null);
    setResult(null);
    try {
      const res = await uploadFile<ImportResult>(importUrl, file);
      setResult(res);
      onImported();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
      if (fileRef.current) fileRef.current.value = '';
    }
  }

  async function exportNow() {
    setExporting(true);
    setError(null);
    try {
      await openBinary(exportUrl, exportFilename);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setExporting(false);
    }
  }

  return (
    <div className="import-export">
      <div className="filters">
        {children}
        <span className="gap" />
        {canExport && (
          <button className="btn" onClick={exportNow} disabled={exporting}>
            {exporting ? 'Exporting...' : 'Export to Excel'}
          </button>
        )}
        {canImport && (
          <>
            <button className="btn" onClick={() => fileRef.current?.click()} disabled={busy}>
              {busy ? 'Importing...' : 'Import from Excel'}
            </button>
            <input ref={fileRef} type="file" accept=".xlsx" style={{ display: 'none' }} onChange={handleFile} />
          </>
        )}
      </div>
      {error && <Alert type="error">{error}</Alert>}
      {result && (
        <Alert type="success">
          Imported {count(result.totalRows ?? 0, 'row')}: {result.created ?? 0} created, {result.updated ?? 0} updated
          {result.ratesAdded != null ? `, ${count(result.ratesAdded, 'new rate')} approved` : ''}.
          {result.warnings && result.warnings.length > 0 && (
            <ul style={{ margin: '6px 0 0' }}>
              {result.warnings.map((w, i) => (
                <li key={i}>{w}</li>
              ))}
            </ul>
          )}
        </Alert>
      )}
    </div>
  );
}
