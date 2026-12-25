import { useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { ApiError, openBinary, uploadDesignPhoto, uploadFile, api, errorMessage } from '../api';
import { useAuth } from '../AuthContext';
import { Alert } from '../components/Alert';
import { canEditLibrary, canManageLibrary } from '../types';

interface ImportRow {
  rowNo: number;
  code: string;
  name: string;
  action: 'new' | 'update' | 'skipped';
  warnings: string[];
}
interface ImportResult {
  rows: ImportRow[];
  created: number;
  updated: number;
  totalRows: number;
  warnings: string[];
  dryRun: boolean;
}
interface PhotoMatch {
  fileName: string;
  designId: number | null;
  code: string | null;
  name: string | null;
  existingPhotos: number;
}

const errText = (e: unknown) => (e instanceof ApiError || e instanceof Error ? e.message : String(e));

export function DesignImportPage() {
  const { user } = useAuth();
  const excelRef = useRef<HTMLInputElement>(null);
  const photoRef = useRef<HTMLInputElement>(null);

  const [excel, setExcel] = useState<File | null>(null);
  const [preview, setPreview] = useState<ImportResult | null>(null);
  const [imported, setImported] = useState<ImportResult | null>(null);
  const [excelError, setExcelError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const [files, setFiles] = useState<File[]>([]);
  const [matches, setMatches] = useState<PhotoMatch[] | null>(null);
  const [photoError, setPhotoError] = useState<string | null>(null);
  const [progress, setProgress] = useState<string | null>(null);
  const [photoResult, setPhotoResult] = useState<{ ok: number; failed: string[] } | null>(null);
  const [dragOver, setDragOver] = useState(false);

  if (!canEditLibrary(user?.role)) return <Alert type="error">Only the Designer, Supervisor or Admin can import designs.</Alert>;

  async function chooseExcel(file: File | undefined) {
    if (!file) return;
    setExcel(file);
    setPreview(null);
    setImported(null);
    setExcelError(null);
    setBusy(true);
    try {
      setPreview(await uploadFile<ImportResult>('/designs/import?dryRun=true', file));
    } catch (e) {
      setExcelError(errText(e));
    } finally {
      setBusy(false);
      if (excelRef.current) excelRef.current.value = '';
    }
  }
  async function doImport() {
    if (!excel) return;
    setBusy(true);
    setExcelError(null);
    try {
      setImported(await uploadFile<ImportResult>('/designs/import', excel));
      setPreview(null);
      setExcel(null);
    } catch (e) {
      setExcelError(errText(e));
    } finally {
      setBusy(false);
    }
  }

  async function choosePhotos(list: FileList | File[]) {
    const picked = Array.from(list).filter((f) => f.type.startsWith('image/')).sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
    setPhotoResult(null);
    setPhotoError(null);
    setFiles(picked);
    setMatches(null);
    if (picked.length === 0) {
      setPhotoError('No pictures found in that selection.');
      return;
    }
    try {
      setMatches(await api.post<PhotoMatch[]>('/designs/photos/match', { fileNames: picked.map((f) => f.name) }));
    } catch (e) {
      setPhotoError(errText(e));
    }
    if (photoRef.current) photoRef.current.value = '';
  }
  async function uploadPhotos() {
    if (!matches) return;
    setPhotoError(null);
    const work = matches.map((m, i) => ({ m, file: files[i] })).filter((w) => w.m.designId != null);
    const failed: string[] = [];
    let ok = 0;
    for (let i = 0; i < work.length; i++) {
      setProgress(`Uploading ${i + 1} of ${work.length}...`);
      try {
        await uploadDesignPhoto(work[i].m.designId!, work[i].file);
        ok++;
      } catch (e) {
        failed.push(`${work[i].file.name}: ${errText(e)}`);
      }
    }
    setProgress(null);
    setPhotoResult({ ok, failed });
    setFiles([]);
    setMatches(null);
  }
  const matched = matches?.filter((m) => m.designId != null).length ?? 0;

  return (
    <div>
      <div className="toolbar">
        <h2>Import / export designs</h2>
        <Link to="/library" className="btn">
          Back to library
        </Link>
      </div>
      <p className="muted" style={{ marginTop: 0 }}>
        Work offline in Excel: download the library, add or edit rows, upload it back. Photos come separately (step 3), matched to designs by file name.
      </p>

      <div className="panel">
        <h4 style={{ marginTop: 0 }}>1. Download the Excel file</h4>
        <p className="muted" style={{ marginTop: 0 }}>
          It contains every design in the library (an empty library gives a blank template), plus a Help sheet explaining each column.
        </p>
        <button className="btn" onClick={() => openBinary('/designs/export.xlsx', 'design-library.xlsx').catch((e) => setExcelError(errorMessage(e)))}>
          Download design-library.xlsx
        </button>
      </div>

      <div className="panel">
        <h4 style={{ marginTop: 0 }}>2. Upload the filled Excel file</h4>
        <p className="muted" style={{ marginTop: 0 }}>
          You see a preview first - nothing is saved until you confirm. New designs arrive as <strong>Drafts</strong>; blank cells never erase existing data.
          {!canManageLibrary(user?.role) && <> Only a Supervisor or Admin can change a design that is already in the library, so rows for existing codes are <strong>skipped</strong>.</>}
        </p>
        <button className="btn" disabled={busy} onClick={() => excelRef.current?.click()}>
          {busy && !preview ? 'Reading...' : 'Choose Excel file...'}
        </button>
        <input ref={excelRef} type="file" accept=".xlsx" style={{ display: 'none' }} onChange={(e) => chooseExcel(e.target.files?.[0])} data-testid="excel-input" />
        {excelError && <div style={{ marginTop: 12 }}><Alert type="error">{excelError}</Alert></div>}

        {preview && (
          <div style={{ marginTop: 14 }}>
            <div className="tag-row" style={{ marginBottom: 8 }}>
              <span className="badge approved">{preview.created} new</span>
              <span className="badge sent">{preview.updated} to update</span>
              {preview.rows.some((r) => r.action === 'skipped') && <span className="badge rejected">{preview.rows.filter((r) => r.action === 'skipped').length} skipped</span>}
              {preview.warnings.length > 0 && <span className="badge pending">{preview.warnings.length} warning{preview.warnings.length === 1 ? '' : 's'}</span>}
            </div>
            <div className="scroll-box" style={{ maxHeight: 320 }}>
              <table>
                <thead>
                  <tr>
                    <th>Row</th>
                    <th>Code</th>
                    <th>Name</th>
                    <th>What happens</th>
                    <th>Notes</th>
                  </tr>
                </thead>
                <tbody>
                  {preview.rows.map((r) => (
                    <tr key={r.rowNo}>
                      <td className="muted">{r.rowNo}</td>
                      <td className="mono">{r.code}</td>
                      <td>{r.name || <span className="muted">(unchanged)</span>}</td>
                      <td>
                        <span className={`badge ${r.action === 'new' ? 'approved' : r.action === 'update' ? 'sent' : 'rejected'}`}>{r.action === 'new' ? 'New draft' : r.action === 'update' ? 'Update' : 'Skipped'}</span>
                      </td>
                      <td style={{ fontSize: 12 }}>
                        {r.warnings.map((w, i) => (
                          <div key={i} style={{ color: 'var(--warning)' }}>{w.replace(/^Row \d+( \([^)]*\))?: /, '')}</div>
                        ))}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="tag-row" style={{ marginTop: 12 }}>
              <button className="btn" onClick={() => { setPreview(null); setExcel(null); }}>
                Cancel
              </button>
              <button className="btn primary" disabled={busy || preview.created + preview.updated === 0} onClick={doImport}>
                {busy ? 'Importing...' : `Import ${preview.created + preview.updated} design${preview.created + preview.updated === 1 ? '' : 's'}`}
              </button>
            </div>
          </div>
        )}
        {imported && (
          <div style={{ marginTop: 12 }}>
            <Alert type="success">
              Imported: {imported.created} new draft{imported.created === 1 ? '' : 's'}, {imported.updated} updated. Now add photos below{canManageLibrary(user?.role) ? ', then publish each design from the library' : ' (a Supervisor or Admin publishes the designs)'}.
            </Alert>
          </div>
        )}
      </div>

      <div className="panel">
        <h4 style={{ marginTop: 0 }}>3. Add photos in bulk</h4>
        <p className="muted" style={{ marginTop: 0 }}>
          Name each picture after its design code - <span className="mono">ALI-BT-0412.jpg</span>, <span className="mono">ALI-BT-0412-2.jpg</span> - and select them all at once. You see which design each one matches before anything uploads. Pictures are shrunk automatically.
        </p>
        <div
          className={`dropzone ${dragOver ? 'over' : ''}`}
          onClick={() => photoRef.current?.click()}
          onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
          onDragLeave={() => setDragOver(false)}
          onDrop={(e) => { e.preventDefault(); setDragOver(false); choosePhotos(e.dataTransfer.files); }}
          role="button"
          tabIndex={0}
          onKeyDown={(e) => e.key === 'Enter' && photoRef.current?.click()}
        >
          {progress ?? 'Drop pictures here, or click to choose several'}
          <input ref={photoRef} type="file" accept="image/*" multiple style={{ display: 'none' }} onChange={(e) => e.target.files && choosePhotos(e.target.files)} data-testid="bulk-photo-input" />
        </div>
        {photoError && <div style={{ marginTop: 12 }}><Alert type="error">{photoError}</Alert></div>}

        {matches && (
          <div style={{ marginTop: 14 }}>
            <div className="tag-row" style={{ marginBottom: 8 }}>
              <span className="badge approved">{matched} matched</span>
              {matches.length - matched > 0 && <span className="badge rejected">{matches.length - matched} with no matching design</span>}
            </div>
            <div className="scroll-box" style={{ maxHeight: 280 }}>
              <table>
                <thead>
                  <tr>
                    <th>File</th>
                    <th>Goes to design</th>
                    <th>Already has</th>
                  </tr>
                </thead>
                <tbody>
                  {matches.map((m, i) => (
                    <tr key={i}>
                      <td className="mono" style={{ fontSize: 12 }}>{m.fileName}</td>
                      <td>{m.designId ? <><span className="mono">{m.code}</span> <span className="muted">{m.name}</span></> : <span style={{ color: 'var(--danger)' }}>No design with this code - skipped</span>}</td>
                      <td className="muted">{m.designId ? `${m.existingPhotos} photo${m.existingPhotos === 1 ? '' : 's'}` : ''}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="tag-row" style={{ marginTop: 12 }}>
              <button className="btn" disabled={!!progress} onClick={() => { setMatches(null); setFiles([]); }}>
                Cancel
              </button>
              <button className="btn primary" disabled={matched === 0 || !!progress} onClick={uploadPhotos}>
                {progress ?? `Upload ${matched} photo${matched === 1 ? '' : 's'}`}
              </button>
            </div>
          </div>
        )}
        {photoResult && (
          <div style={{ marginTop: 12 }}>
            <Alert type={photoResult.failed.length ? 'warning' : 'success'}>
              {photoResult.ok} photo{photoResult.ok === 1 ? '' : 's'} uploaded.
              {photoResult.failed.length > 0 && (
                <ul style={{ margin: '6px 0 0' }}>
                  {photoResult.failed.map((f, i) => (
                    <li key={i}>{f}</li>
                  ))}
                </ul>
              )}
            </Alert>
          </div>
        )}
      </div>
    </div>
  );
}
