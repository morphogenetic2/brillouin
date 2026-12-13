import {
  APP_VERSION,
  regionCodeToName,
  type GridGeometry,
  type ParameterKey,
  type RegionCodeValue,
  type SliceFlag,
  type SliceBoxPlots,
  type SliceSettings,
  type SliceStats,
} from './types';

/**
 * RFC 4180 CSV field quoting.
 */
export function csvQuote(value: string): string {
  if (/[",\r\n]/.test(value)) {
    return `"${value.replace(/"/g, '""')}"`;
  }
  return value;
}

/**
 * Formats a number as shortest round-trip text, or empty string for NaN / Infinity / null / undefined.
 */
export function csvNumber(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '';
  return String(value);
}

export interface ResultsCsvSliceInput {
  acquisition: string;
  zAbs: number | null;
  stats: SliceStats | null;
  /** Medians / quartiles per region and parameter (empty columns when absent). */
  boxPlots?: SliceBoxPlots | null;
  settings: SliceSettings;
  threshold: number | null;
  /** Image the threshold applies to: 'brightfield' (grey level 0-255) or a map parameter (map units). */
  thresholdSource?: string | null;
  /** Stack the slice belongs to (e.g. "Stack 2 (X -1342.4, Y 4997.5 µm)"). */
  stack?: string | null;
  imageScalePxPerMm: number | null;
  flags: readonly SliceFlag[];
  reviewed: boolean;
}

const RESULTS_HEADERS = [
  'acquisition',
  'z_abs',
  'region',
  'parameter',
  'n',
  'n_excluded',
  'mean',
  'sd',
  'cutoff',
  'band_fg_cells',
  'band_bg_cells',
  'exclude_outer_ring',
  'threshold',
  'app_version',
  'image_scale_px_per_mm',
  'flags',
  'reviewed',
  'mask_mode',
  // Appended columns (kept last so existing column positions stay stable)
  'threshold_source',
  'stack',
  'median',
  'q1',
  'q3',
  'edge_gap_cells',
] as const;

const PARAMS: readonly ParameterKey[] = ['shift', 'fwhm', 'amplitude'];
const REGIONS: readonly ('foreground' | 'background')[] = ['foreground', 'background'];

/**
 * Generates results.csv: 6 rows per slice (foreground/background x shift/fwhm/amplitude).
 */
export function buildResultsCsv(slices: readonly ResultsCsvSliceInput[]): string {
  const lines: string[] = [RESULTS_HEADERS.join(',')];

  for (const slice of slices) {
    const flagsStr = slice.flags.join(';');
    for (const region of REGIONS) {
      for (const param of PARAMS) {
        const st = slice.stats ? slice.stats[region][param] : null;
        const box = slice.boxPlots?.[param]?.[region] ?? null;
        const hasBox = Boolean(box && box.n > 0);
        const row = [
          csvQuote(slice.acquisition),
          csvNumber(slice.zAbs),
          region,
          param,
          st ? String(st.n) : '',
          st ? String(st.nExcluded) : '',
          csvNumber(st?.mean),
          csvNumber(st?.sd),
          slice.settings.maskDownsampleMode === 'fiji-bilinear'
            ? ''
            : csvNumber(slice.settings.cutoff),
          String(slice.settings.bandFgCells),
          String(slice.settings.bandBgCells),
          slice.settings.excludeOuterRing ? 'true' : 'false',
          csvNumber(slice.threshold),
          APP_VERSION,
          csvNumber(slice.imageScalePxPerMm),
          csvQuote(flagsStr),
          slice.reviewed ? 'true' : 'false',
          slice.settings.maskDownsampleMode,
          csvQuote(slice.thresholdSource ?? ''),
          csvQuote(slice.stack ?? ''),
          hasBox ? csvNumber(box!.median) : '',
          hasBox ? csvNumber(box!.q1) : '',
          hasBox ? csvNumber(box!.q3) : '',
          slice.settings.maskDownsampleMode === 'fiji-bilinear'
            ? ''
            : String(slice.settings.edgeGapCells),
        ];
        lines.push(row.join(','));
      }
    }
  }

  return lines.join('\r\n') + '\r\n';
}

export interface CellsCsvInput {
  acquisition: string;
  geom: GridGeometry;
  stepMm: number;
  xValuesMm: readonly number[];
  yValuesMm: readonly number[];
  regions: Uint8Array;
  shift: Float64Array;
  fwhm: Float64Array;
  amplitude: Float64Array;
}

/**
 * Generates cells.csv for the selected slice:
 * acquisition, x_um, y_um, region, shift, fwhm, amplitude
 */
export function buildCellsCsv(input: CellsCsvInput): string {
  const { acquisition, geom, stepMm, xValuesMm, yValuesMm, regions, shift, fwhm, amplitude } = input;
  const lines: string[] = ['acquisition,x_um,y_um,region,shift,fwhm,amplitude'];
  // Only the scanned nx x ny area: rows/columns beyond it are NaN padding of the square N x N grid
  const { N, nx, ny } = geom;

  for (let j = 0; j < ny; j++) {
    const yUm =
      j < yValuesMm.length
        ? yValuesMm[j]! * 1000
        : (yValuesMm[0] ?? 0) * 1000 + j * stepMm * 1000;
    for (let i = 0; i < nx; i++) {
      const idx = j * N + i;
      const xUm =
        i < xValuesMm.length
          ? xValuesMm[i]! * 1000
          : (xValuesMm[0] ?? 0) * 1000 + i * stepMm * 1000;
      const regName = regionCodeToName((regions[idx] ?? 3) as RegionCodeValue);
      lines.push(
        [
          csvQuote(acquisition),
          csvNumber(Math.round(xUm * 1e6) / 1e6),
          csvNumber(Math.round(yUm * 1e6) / 1e6),
          regName,
          csvNumber(shift[idx]),
          csvNumber(fwhm[idx]),
          csvNumber(amplitude[idx]),
        ].join(','),
      );
    }
  }

  return lines.join('\r\n') + '\r\n';
}
