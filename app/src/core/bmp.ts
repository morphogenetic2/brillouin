import type { DecodedImage } from './types';

/**
 * Pure TypeScript BMP decoder supporting uncompressed 8-bit paletted, 24-bit BGR,
 * and 32-bit BGRA BMPs (both bottom-up and top-down). Always returns top-down RGBA.
 */
export function decodeBmp(buffer: ArrayBuffer): DecodedImage {
  const view = new DataView(buffer);
  const bytes = new Uint8Array(buffer);

  if (buffer.byteLength < 54) {
    throw new Error('Invalid BMP: file too small');
  }
  if (bytes[0] !== 0x42 || bytes[1] !== 0x4d) {
    throw new Error('Invalid BMP: missing BM signature');
  }

  const dataOffset = view.getUint32(10, true);
  const headerSize = view.getUint32(14, true);
  if (headerSize < 40) {
    throw new Error(`Unsupported BMP header size: ${headerSize}`);
  }

  const width = view.getInt32(18, true);
  const rawHeight = view.getInt32(22, true);
  const bpp = view.getUint16(28, true);
  const compression = view.getUint32(30, true);

  if (width <= 0 || rawHeight === 0) {
    throw new Error(`Invalid BMP dimensions: ${width}x${rawHeight}`);
  }
  if (compression !== 0 && compression !== 3) {
    throw new Error(`Unsupported BMP compression: ${compression}`);
  }

  const height = Math.abs(rawHeight);
  const topDown = rawHeight < 0;
  const rgba = new Uint8ClampedArray(width * height * 4);

  if (bpp === 8) {
    const paletteOffset = 14 + headerSize;
    const colorsUsed = view.getUint32(46, true) || 256;
    const palette = new Uint8Array(colorsUsed * 3);
    for (let i = 0; i < colorsUsed; i++) {
      const po = paletteOffset + i * 4;
      palette[i * 3] = bytes[po + 2] ?? 0; // R
      palette[i * 3 + 1] = bytes[po + 1] ?? 0; // G
      palette[i * 3 + 2] = bytes[po] ?? 0; // B
    }
    const rowStride = Math.ceil(width / 4) * 4;
    for (let y = 0; y < height; y++) {
      const srcRow = topDown ? y : height - 1 - y;
      const srcOff = dataOffset + srcRow * rowStride;
      const dstRowOff = y * width * 4;
      for (let x = 0; x < width; x++) {
        const idx = bytes[srcOff + x] ?? 0;
        const dst = dstRowOff + x * 4;
        rgba[dst] = palette[idx * 3] ?? 0;
        rgba[dst + 1] = palette[idx * 3 + 1] ?? 0;
        rgba[dst + 2] = palette[idx * 3 + 2] ?? 0;
        rgba[dst + 3] = 255;
      }
    }
    return { width, height, rgba };
  }

  if (bpp === 24 || bpp === 32) {
    const bytesPerPixel = bpp / 8;
    const rowStride = Math.ceil((width * bytesPerPixel) / 4) * 4;

    if (bpp === 32 && compression === 3 && buffer.byteLength >= 66) {
      // BI_BITFIELDS: 32-bit masks sit at offset 54 (immediately after the 40-byte DIB core)
      const rMask = view.getUint32(54, true);
      const gMask = view.getUint32(58, true);
      const bMask = view.getUint32(62, true);
      const maskShift = (mask: number): number => {
        if (mask === 0) return 0;
        let m = mask >>> 0;
        let shift = 0;
        while ((m & 1) === 0) {
          m >>>= 1;
          shift++;
        }
        return shift;
      };
      const maskMax = (mask: number, shift: number): number => (mask >>> shift) || 1;
      const rShift = maskShift(rMask);
      const gShift = maskShift(gMask);
      const bShift = maskShift(bMask);
      const rMax = maskMax(rMask, rShift);
      const gMax = maskMax(gMask, gShift);
      const bMax = maskMax(bMask, bShift);

      for (let y = 0; y < height; y++) {
        const srcRow = topDown ? y : height - 1 - y;
        const srcOff = dataOffset + srcRow * rowStride;
        const dstRowOff = y * width * 4;
        for (let x = 0; x < width; x++) {
          const p = srcOff + x * 4;
          const dst = dstRowOff + x * 4;
          const px = p + 4 <= buffer.byteLength ? view.getUint32(p, true) : 0;
          rgba[dst] = rMask ? Math.round((((px & rMask) >>> rShift) / rMax) * 255) : 0;
          rgba[dst + 1] = gMask ? Math.round((((px & gMask) >>> gShift) / gMax) * 255) : 0;
          rgba[dst + 2] = bMask ? Math.round((((px & bMask) >>> bShift) / bMax) * 255) : 0;
          rgba[dst + 3] = 255;
        }
      }
      return { width, height, rgba };
    }

    for (let y = 0; y < height; y++) {
      const srcRow = topDown ? y : height - 1 - y;
      const srcOff = dataOffset + srcRow * rowStride;
      const dstRowOff = y * width * 4;
      for (let x = 0; x < width; x++) {
        const p = srcOff + x * bytesPerPixel;
        const dst = dstRowOff + x * 4;
        rgba[dst] = bytes[p + 2] ?? 0; // R
        rgba[dst + 1] = bytes[p + 1] ?? 0; // G
        rgba[dst + 2] = bytes[p] ?? 0; // B
        rgba[dst + 3] = 255;
      }
    }
    return { width, height, rgba };
  }

  throw new Error(`Unsupported BMP bit depth: ${bpp}`);
}
