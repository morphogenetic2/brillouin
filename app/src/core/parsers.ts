import type { FitParamsData, MapMatrix, ScanPointRow, ScanTableData, SkippedFolder } from './types';

export interface ParsedFolderTimestamp {
  timestampMs: number;
  suffix: number;
  valid: boolean;
}

/**
 * Parses acquisition folder name: DD-MM-YYYY_HH-MM-SS optionally followed by _N.
 */
export function parseFolderTimestamp(folderName: string): ParsedFolderTimestamp {
  const m = /^(\d{2})-(\d{2})-(\d{4})_(\d{2})-(\d{2})-(\d{2})(?:_(\d+))?$/.exec(folderName.trim());
  if (!m) {
    return { timestampMs: Number.POSITIVE_INFINITY, suffix: 0, valid: false };
  }
  const day = Number(m[1]);
  const month = Number(m[2]);
  const year = Number(m[3]);
  const hour = Number(m[4]);
  const minute = Number(m[5]);
  const second = Number(m[6]);
  const suffix = m[7] !== undefined ? Number(m[7]) : 0;
  const timestampMs = Date.UTC(year, month - 1, day, hour, minute, second);
  return { timestampMs, suffix, valid: Number.isFinite(timestampMs) };
}

export interface StageCoords {
  xAbs: number | null;
  yAbs: number | null;
  zAbs: number | null;
}

/**
 * Extracts Xabs, Yabs, Zabs from Full_View_Camera_Image_with_Scan_Region__Xabs_<x> __Yabs_<y> __Zabs_<z>__...bmp
 */
export function parseBfFilenameCoords(fileName: string): StageCoords {
  const xMatch = /Xabs_([+-]?\d+(?:\.\d+)?)/i.exec(fileName);
  const yMatch = /Yabs_([+-]?\d+(?:\.\d+)?)/i.exec(fileName);
  const zMatch = /Zabs_([+-]?\d+(?:\.\d+)?)/i.exec(fileName);
  return {
    xAbs: xMatch ? Number(xMatch[1]) : null,
    yAbs: yMatch ? Number(yMatch[1]) : null,
    zAbs: zMatch ? Number(zMatch[1]) : null,
  };
}

/**
 * Parses a matrix CSV (Shift_Map.csv, FWHM_Map.csv, Amplitude_Map.csv) into a row-major Float64Array.
 */
export function parseMapCsv(text: string): MapMatrix {
  const lines = text
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.length > 0);

  if (lines.length === 0) {
    throw new Error('Map CSV is empty');
  }

  const parsedRows: number[][] = [];
  let maxCols = 0;

  for (const line of lines) {
    const tokens = line.split(',');
    const row: number[] = [];
    for (const tok of tokens) {
      const trimmed = tok.trim();
      if (trimmed === '' || trimmed.toLowerCase() === 'nan') {
        row.push(Number.NaN);
      } else {
        const val = Number(trimmed);
        row.push(Number.isFinite(val) ? val : Number.NaN);
      }
    }
    if (row.length > maxCols) maxCols = row.length;
    parsedRows.push(row);
  }

  const height = parsedRows.length;
  const width = maxCols;
  const data = new Float64Array(width * height);
  data.fill(Number.NaN);

  for (let r = 0; r < height; r++) {
    const row = parsedRows[r]!;
    for (let c = 0; c < row.length; c++) {
      data[r * width + c] = row[c]!;
    }
  }

  return { data, width, height };
}

function parseFiniteNumber(raw: string | undefined): number {
  if (raw === undefined) return Number.NaN;
  const trimmed = raw.trim();
  if (trimmed === '' || trimmed.toLowerCase() === 'nan') return Number.NaN;
  const val = Number(trimmed);
  return Number.isFinite(val) ? val : Number.NaN;
}

/**
 * Parses Scan_Parameters_and_Analysis.csv.
 */
export function parseScanTableCsv(text: string): ScanTableData {
  const lines = text
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.length > 0);

  if (lines.length < 2) {
    throw new Error('Scan_Parameters_and_Analysis.csv has no data rows');
  }

  const rows: ScanPointRow[] = [];
  const xSet = new Set<number>();
  const ySet = new Set<number>();

  // Skip header line
  for (let i = 1; i < lines.length; i++) {
    const parts = lines[i]!.split(',').map((s) => s.trim());
    if (parts.length < 4) continue;
    const id = parseFiniteNumber(parts[0]);
    const xMm = parseFiniteNumber(parts[2]);
    const yMm = parseFiniteNumber(parts[3]);
    const shift = parseFiniteNumber(parts[4]);
    const fwhm = parseFiniteNumber(parts[5]);
    const amplitude = parseFiniteNumber(parts[6]);
    if (!Number.isFinite(xMm) || !Number.isFinite(yMm)) continue;

    // Round to 6 decimals to avoid float noise when counting unique positions
    const xKey = Math.round(xMm * 1e6) / 1e6;
    const yKey = Math.round(yMm * 1e6) / 1e6;
    xSet.add(xKey);
    ySet.add(yKey);

    rows.push({
      id: Number.isFinite(id) ? id : rows.length,
      xMm,
      yMm,
      shift: Number.isFinite(shift) ? shift : Number.NaN,
      fwhm: Number.isFinite(fwhm) ? fwhm : Number.NaN,
      amplitude: Number.isFinite(amplitude) ? amplitude : Number.NaN,
    });
  }

  const xValuesMm = Array.from(xSet).sort((a, b) => a - b);
  const yValuesMm = Array.from(ySet).sort((a, b) => a - b);

  const nx = xValuesMm.length;
  const ny = yValuesMm.length;

  const diffs: number[] = [];
  for (let i = 1; i < xValuesMm.length; i++) {
    const d = xValuesMm[i]! - xValuesMm[i - 1]!;
    if (d > 1e-9) diffs.push(d);
  }
  for (let i = 1; i < yValuesMm.length; i++) {
    const d = yValuesMm[i]! - yValuesMm[i - 1]!;
    if (d > 1e-9) diffs.push(d);
  }
  diffs.sort((a, b) => a - b);
  const stepMm = diffs.length > 0 ? diffs[Math.floor(diffs.length / 2)]! : 0;

  return { rows, nx, ny, stepMm, xValuesMm, yValuesMm };
}

/**
 * Parses Scan Fitting Parameters.csv to extract X Center, px, Y Center, px, and Laser Wavelength, nm.
 */
export function parseFitParamsCsv(text: string): FitParamsData {
  let fitCenterX: number | null = null;
  let fitCenterY: number | null = null;
  let laserWavelengthNm: number | null = null;

  const lines = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
  for (const rawLine of lines) {
    const line = rawLine.trim();
    const eqIdx = line.indexOf('=');
    if (eqIdx === -1) continue;
    const key = line.slice(0, eqIdx).trim().toLowerCase();
    const val = parseFiniteNumber(line.slice(eqIdx + 1));
    if (!Number.isFinite(val)) continue;

    if (key === 'x center, px' || key === 'x center') {
      fitCenterX = val;
    } else if (key === 'y center, px' || key === 'y center') {
      fitCenterY = val;
    } else if (key === 'laser wavelength, nm' || key === 'laser wavelength') {
      laserWavelengthNm = val;
    }
  }

  return { fitCenterX, fitCenterY, laserWavelengthNm };
}

export interface FileEntry {
  name: string;
  relativePath: string;
  file: File;
}

export interface DiscoveredAcquisition {
  id: string; // unique label (folder name, or parent/folder if duplicate)
  folderName: string;
  dirPath: string;
  timestampMs: number;
  suffix: number;
  zAbs: number | null;
  xAbs: number | null;
  yAbs: number | null;
  files: {
    shiftMap: File;
    fwhmMap: File;
    amplitudeMap: File;
    scanTable: File;
    fitParams: File;
    bfImage?: File;
    frontPanel?: File;
    spectraFiles: Map<number, File>;
  };
}

export interface DiscoveryResult {
  acquisitions: DiscoveredAcquisition[];
  skipped: SkippedFolder[];
}

const REQUIRED_FILES = [
  'Shift_Map.csv',
  'FWHM_Map.csv',
  'Amplitude_Map.csv',
  'Scan_Parameters_and_Analysis.csv',
  'Scan Fitting Parameters.csv',
] as const;

export type InputFileItem = File | { file: File; relativePath: string };

/**
 * Groups selected or dropped browser File objects into acquisition folders and skipped folders.
 * Supports loading either a single acquisition folder or a parent folder containing z-stack sub-folders.
 */
export function discoverAcquisitions(fileList: FileList | InputFileItem[]): DiscoveryResult {
  const dirMap = new Map<string, Map<string, File>>();
  const spectraByParentDir = new Map<string, Map<number, File>>();
  const allDirs = new Set<string>();

  const items = Array.from(fileList as ArrayLike<InputFileItem>);
  for (const item of items) {
    const file = item instanceof File ? item : item.file;
    const rawRel = item instanceof File ? file.webkitRelativePath || file.name : item.relativePath;
    const rel = rawRel.replace(/\\/g, '/').replace(/^\/+/, '');
    const parts = rel.split('/').filter(Boolean);
    if (parts.length === 0) continue;
    const fileName = parts[parts.length - 1]!;
    const dirPath = parts.length > 1 ? parts.slice(0, -1).join('/') : '.';

    // Index Spectra/Spectrum_NNNNN.csv lazily against its parent acquisition folder
    const dirName = parts.length > 1 ? parts[parts.length - 2]! : dirPath;
    if (dirName.toLowerCase() === 'spectra') {
      const m = /^spectrum_(\d+)\.csv$/i.exec(fileName);
      if (m) {
        const parentDir = parts.length > 2 ? parts.slice(0, -2).join('/') : '.';
        let specMap = spectraByParentDir.get(parentDir);
        if (!specMap) {
          specMap = new Map<number, File>();
          spectraByParentDir.set(parentDir, specMap);
        }
        specMap.set(Number(m[1]), file);
      }
      continue;
    }

    allDirs.add(dirPath);
    let fileMap = dirMap.get(dirPath);
    if (!fileMap) {
      fileMap = new Map<string, File>();
      dirMap.set(dirPath, fileMap);
    }
    fileMap.set(fileName, file);
  }

  // Filter out pure container parent directories that have child directories containing maps
  const dirsWithMaps = new Set<string>();
  for (const [dirPath, fMap] of dirMap.entries()) {
    if (fMap.has('Shift_Map.csv') || fMap.has('FWHM_Map.csv') || fMap.has('Amplitude_Map.csv')) {
      dirsWithMaps.add(dirPath);
    }
  }

  const isParentOfMapDir = (dirPath: string): boolean => {
    const prefix = dirPath === '.' ? '' : dirPath + '/';
    for (const md of dirsWithMaps) {
      if (md !== dirPath && (prefix === '' || md.startsWith(prefix))) {
        return true;
      }
    }
    return false;
  };

  interface RawAcq {
    folderName: string;
    dirPath: string;
    timestampMs: number;
    suffix: number;
    xAbs: number | null;
    yAbs: number | null;
    zAbs: number | null;
    files: DiscoveredAcquisition['files'];
  }

  const rawAcqs: RawAcq[] = [];
  const skipped: SkippedFolder[] = [];

  for (const dirPath of Array.from(allDirs).sort()) {
    const fMap = dirMap.get(dirPath);
    if (!fMap) continue;

    const hasAnyMap =
      fMap.has('Shift_Map.csv') || fMap.has('FWHM_Map.csv') || fMap.has('Amplitude_Map.csv');

    if (!hasAnyMap) {
      if (!isParentOfMapDir(dirPath)) {
        skipped.push({ name: dirPath, reason: 'No map files found' });
      }
      continue;
    }

    const missing: string[] = [];
    for (const req of REQUIRED_FILES) {
      if (!fMap.has(req)) missing.push(req);
    }

    let bfImage: File | undefined;
    let frontPanel: File | undefined;
    for (const [fname, f] of fMap.entries()) {
      const lower = fname.toLowerCase();
      if (lower.startsWith('full_view_camera_image_with_scan_region') && lower.endsWith('.bmp')) {
        bfImage = f;
      } else if (lower.startsWith('front_panel') && lower.endsWith('.bmp')) {
        frontPanel = f;
      }
    }

    if (missing.length > 0) {
      skipped.push({ name: dirPath, reason: `Missing required file(s): ${missing.join(', ')}` });
      continue;
    }

    const parts = dirPath.split('/');
    const folderName = parts[parts.length - 1] ?? dirPath;
    const ts = parseFolderTimestamp(folderName);
    const coords = parseBfFilenameCoords(bfImage?.name ?? frontPanel?.name ?? '');

    rawAcqs.push({
      folderName,
      dirPath,
      timestampMs: ts.timestampMs,
      suffix: ts.suffix,
      xAbs: coords.xAbs,
      yAbs: coords.yAbs,
      zAbs: coords.zAbs,
      files: {
        shiftMap: fMap.get('Shift_Map.csv')!,
        fwhmMap: fMap.get('FWHM_Map.csv')!,
        amplitudeMap: fMap.get('Amplitude_Map.csv')!,
        scanTable: fMap.get('Scan_Parameters_and_Analysis.csv')!,
        fitParams: fMap.get('Scan Fitting Parameters.csv')!,
        bfImage,
        frontPanel,
        spectraFiles: spectraByParentDir.get(dirPath) ?? new Map<number, File>(),
      },
    });
  }

  // Disambiguate duplicate folder names using distinguishing parent path
  const nameCounts = new Map<string, number>();
  for (const a of rawAcqs) {
    nameCounts.set(a.folderName, (nameCounts.get(a.folderName) ?? 0) + 1);
  }

  const acquisitions: DiscoveredAcquisition[] = rawAcqs.map((a) => {
    const id = (nameCounts.get(a.folderName) ?? 0) > 1 ? a.dirPath : a.folderName;
    return {
      id,
      folderName: a.folderName,
      dirPath: a.dirPath,
      timestampMs: a.timestampMs,
      suffix: a.suffix,
      xAbs: a.xAbs,
      yAbs: a.yAbs,
      zAbs: a.zAbs,
      files: a.files,
    };
  });

  // Sort by timestamp, then suffix, then id
  acquisitions.sort((a, b) => {
    if (a.timestampMs !== b.timestampMs) return a.timestampMs - b.timestampMs;
    if (a.suffix !== b.suffix) return a.suffix - b.suffix;
    return a.id.localeCompare(b.id);
  });

  return { acquisitions, skipped };
}
