import workerBundleCode from '../generated/analysis.worker.bundle.js?raw';
import type { FrameRect, MaskOp, SliceSettings, ThresholdSource } from '../core/types';
import type {
  AnalyzeSlicePayload,
  ComputeOtsuPayload,
  LoadSlicePayload,
  WorkerRequest,
  WorkerResponse,
} from './protocol';

interface PendingEntry {
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
  sliceId?: string;
  /** clearAll() generation and per-slice removal token at send time (guards stale load replies). */
  generation: number;
  sliceToken: number;
}

export interface LoadSliceArgs {
  sliceId: string;
  shiftCsv: string;
  fwhmCsv: string;
  amplitudeCsv: string;
  scanTableCsv: string;
  fitParamsCsv: string;
  bfBmpBuffer?: ArrayBuffer;
  frontPanelBmpBuffer?: ArrayBuffer;
}

export interface HydrateSliceArgs {
  sliceId: string;
  width: number;
  height: number;
  inpaintedGray: Uint8Array;
  hasUsableBf?: boolean;
  N: number;
  nx: number;
  ny: number;
  stepMm: number;
  shiftMap: Float64Array;
  fwhmMap: Float64Array;
  amplitudeMap: Float64Array;
}

export interface AnalyzeSliceArgs {
  sliceId: string;
  frame: FrameRect | null;
  ops: MaskOp[];
  settings: SliceSettings;
  pxPerMm: number | null;
  cropHistogram: boolean;
  histogramSource?: ThresholdSource;
  returnMasks: boolean;
  skipHistogram?: boolean;
  mapOnly?: boolean;
}

/**
 * Manages the inlined Blob-URL Web Worker with:
 * - requestId correlation
 * - per-slice request coalescing (superseded analyze requests are dropped)
 * - automatic crash recovery
 */
export class AnalysisWorkerClient {
  private worker: Worker | null = null;
  private workerUrl: string | null = null;
  private nextRequestId = 1;
  private pending = new Map<number, PendingEntry>();
  private latestAnalyzeSeq = new Map<string, number>();
  private loadedSlices = new Set<string>();
  private inFlightHydrations = new Map<string, Promise<void>>();
  /** Bumped by clearAll()/resetWorker(); load replies from an older generation never mark a slice loaded. */
  private generation = 0;
  /** Bumped per slice by removeSlice(); load replies sent before the removal never mark it loaded. */
  private sliceTokens = new Map<string, number>();

  private isCurrentLoad(entry: PendingEntry, sliceId: string): boolean {
    return (
      entry.generation === this.generation &&
      entry.sliceToken === (this.sliceTokens.get(sliceId) ?? 0)
    );
  }

  private ensureWorker(): Worker {
    if (this.worker) return this.worker;
    const blob = new Blob([workerBundleCode], { type: 'application/javascript' });
    this.workerUrl = URL.createObjectURL(blob);
    const w = new Worker(this.workerUrl);

    w.onmessage = (ev: MessageEvent<WorkerResponse>) => {
      const msg = ev.data;
      const entry = this.pending.get(msg.requestId);
      if (!entry) return;
      this.pending.delete(msg.requestId);

      if (msg.type === 'error') {
        entry.reject(new Error(msg.message));
      } else if (msg.type === 'loadSliceResult') {
        if (this.isCurrentLoad(entry, msg.payload.sliceId)) {
          this.loadedSlices.add(msg.payload.sliceId);
        }
        entry.resolve(msg.payload);
      } else if (msg.type === 'hydrateSliceResult') {
        if (this.isCurrentLoad(entry, msg.sliceId)) {
          this.loadedSlices.add(msg.sliceId);
        }
        entry.resolve(undefined);
      } else if (msg.type === 'analyzeSliceResult') {
        entry.resolve(msg.payload);
      } else if (msg.type === 'computeOtsuResult') {
        entry.resolve(msg.payload);
      } else if (msg.type === 'removeSliceResult') {
        this.loadedSlices.delete(msg.sliceId);
        entry.resolve(undefined);
      } else if (msg.type === 'clearAllResult') {
        entry.resolve(undefined);
      }
    };

    w.onerror = (ev: ErrorEvent) => {
      const message = ev.message || 'Analysis worker crashed';
      this.resetWorker(new Error(message));
    };

    // A reply that cannot be deserialized has no requestId to settle, so fail everything
    // pending rather than leaving promises (and "analyzing" spinners) hanging forever.
    w.onmessageerror = () => {
      this.resetWorker(new Error('Analysis worker sent an unreadable message'));
    };

    this.worker = w;
    return w;
  }

  private resetWorker(reason: Error): void {
    if (this.worker) {
      this.worker.terminate();
      this.worker = null;
    }
    if (this.workerUrl) {
      URL.revokeObjectURL(this.workerUrl);
      this.workerUrl = null;
    }
    for (const entry of this.pending.values()) {
      entry.reject(reason);
    }
    this.pending.clear();
    this.latestAnalyzeSeq.clear();
    this.loadedSlices.clear();
    this.inFlightHydrations.clear();
    this.generation++;
  }

  hasSlice(sliceId: string): boolean {
    return this.worker !== null && this.loadedSlices.has(sliceId);
  }

  /** True while a newer analyze request for this slice is still awaiting its reply. */
  isAnalyzePending(sliceId: string): boolean {
    const latest = this.latestAnalyzeSeq.get(sliceId);
    return latest !== undefined && this.pending.has(latest);
  }

  async hydrateSlice(args: HydrateSliceArgs): Promise<void> {
    if (this.hasSlice(args.sliceId)) return;
    const existing = this.inFlightHydrations.get(args.sliceId);
    if (existing) return existing;

    const requestId = this.nextRequestId++;
    const grayCopy = new Uint8Array(args.inpaintedGray);
    const shiftCopy = new Float64Array(args.shiftMap);
    const fwhmCopy = new Float64Array(args.fwhmMap);
    const ampCopy = new Float64Array(args.amplitudeMap);
    const promise = this.send<void>(
      {
        type: 'hydrateSlice',
        requestId,
        sliceId: args.sliceId,
        width: args.width,
        height: args.height,
        inpaintedGray: grayCopy,
        hasUsableBf: args.hasUsableBf,
        N: args.N,
        nx: args.nx,
        ny: args.ny,
        stepMm: args.stepMm,
        shiftMap: shiftCopy,
        fwhmMap: fwhmCopy,
        amplitudeMap: ampCopy,
      },
      [grayCopy.buffer, shiftCopy.buffer, fwhmCopy.buffer, ampCopy.buffer],
      args.sliceId,
    ).finally(() => {
      if (this.inFlightHydrations.get(args.sliceId) === promise) {
        this.inFlightHydrations.delete(args.sliceId);
      }
    });
    this.inFlightHydrations.set(args.sliceId, promise);
    return promise;
  }

  private send<T>(req: WorkerRequest, transfer: Transferable[] = [], sliceId?: string): Promise<T> {
    const w = this.ensureWorker();
    return new Promise<T>((resolve, reject) => {
      this.pending.set(req.requestId, {
        resolve: resolve as (v: unknown) => void,
        reject,
        sliceId,
        generation: this.generation,
        sliceToken: sliceId ? (this.sliceTokens.get(sliceId) ?? 0) : 0,
      });
      try {
        w.postMessage(req, transfer);
      } catch (err) {
        this.pending.delete(req.requestId);
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }

  async clearAll(): Promise<void> {
    const requestId = this.nextRequestId++;
    this.latestAnalyzeSeq.clear();
    this.loadedSlices.clear();
    this.inFlightHydrations.clear();
    this.sliceTokens.clear();
    this.generation++;
    await this.send<void>({ type: 'clearAll', requestId });
  }

  async removeSlice(sliceId: string): Promise<void> {
    this.latestAnalyzeSeq.delete(sliceId);
    this.loadedSlices.delete(sliceId);
    this.inFlightHydrations.delete(sliceId);
    this.sliceTokens.set(sliceId, (this.sliceTokens.get(sliceId) ?? 0) + 1);
    if (!this.worker) return;
    const requestId = this.nextRequestId++;
    await this.send<void>({ type: 'removeSlice', requestId, sliceId }, [], sliceId);
  }

  async loadSlice(args: LoadSliceArgs): Promise<LoadSlicePayload> {
    const requestId = this.nextRequestId++;
    const transfers: Transferable[] = [];
    if (args.bfBmpBuffer) transfers.push(args.bfBmpBuffer);
    if (args.frontPanelBmpBuffer) transfers.push(args.frontPanelBmpBuffer);
    return this.send<LoadSlicePayload>(
      {
        type: 'loadSlice',
        requestId,
        ...args,
      },
      transfers,
      args.sliceId,
    );
  }

  /**
   * Coalesces analyze requests per slice: returns null if a newer request superseded this one.
   */
  async analyzeSlice(args: AnalyzeSliceArgs): Promise<AnalyzeSlicePayload | null> {
    const requestId = this.nextRequestId++;
    this.latestAnalyzeSeq.set(args.sliceId, requestId);

    const result = await this.send<AnalyzeSlicePayload>(
      {
        type: 'analyzeSlice',
        requestId,
        ...args,
      },
      [],
      args.sliceId,
    );

    if (this.latestAnalyzeSeq.get(args.sliceId) !== requestId) {
      return null; // stale result dropped
    }
    return result;
  }

  async computeOtsu(
    sliceId: string,
    frame: FrameRect | null,
    cropHistogram: boolean,
    histogramSource: ThresholdSource = 'brightfield',
    mapOnly = false,
  ): Promise<ComputeOtsuPayload> {
    const requestId = this.nextRequestId++;
    return this.send<ComputeOtsuPayload>(
      {
        type: 'computeOtsu',
        requestId,
        sliceId,
        frame,
        cropHistogram,
        histogramSource,
        mapOnly,
      },
      [],
      sliceId,
    );
  }

  dispose(): void {
    this.resetWorker(new Error('Worker disposed'));
  }
}
