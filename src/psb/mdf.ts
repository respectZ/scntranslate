import { decompressSync, deflateSync } from "fflate";

/** MDF signature bytes: "mdf" */
const MDF_SIG = [0x6d, 0x64, 0x66] as const;

/**
 * Check if a buffer starts with the MDF signature "mdf" (first 3 bytes).
 */
export function isMDF(buf: Uint8Array): boolean {
  return (
    buf.length >= 3 &&
    buf[0] === MDF_SIG[0] &&
    buf[1] === MDF_SIG[1] &&
    buf[2] === MDF_SIG[2]
  );
}

/**
 * Extract PSB bytes from an MDF-wrapped buffer.
 *
 * MDF format (8-byte header + zlib/deflate payload):
 *   bytes 0–3 : signature "mdf\0"
 *   bytes 4–7 : declared decompressed length (uint32 LE)
 *   bytes 8+   : compressed payload (raw DEFLATE)
 *
 * Throws if the signature is missing or if the declared length
 * does not match the actual decompressed length.
 */
export function extractMDF(buf: Uint8Array): Uint8Array {
  if (buf.length < 8) {
    throw new Error("MDF buffer too short: missing 8-byte header");
  }

  // Verify signature
  if (buf[0] !== MDF_SIG[0] || buf[1] !== MDF_SIG[1] || buf[2] !== MDF_SIG[2] || buf[3] !== 0x00) {
    throw new Error("Not a valid MDF file: missing 'mdf\\0' signature");
  }

  // Read declared length (uint32 LE at offset 4)
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const declaredLength = dv.getUint32(4, true);

  // Decompress the payload (skip 8-byte header)
  const decompressed = decompressSync(buf.subarray(8));

  // Assert declared length matches actual decompressed length
  if (decompressed.length !== declaredLength) {
    throw new Error(
      `MDF declared length mismatch: declared ${declaredLength}, got ${decompressed.length}`,
    );
  }

  return decompressed;
}

/**
 * Compress PSB bytes into an MDF-wrapped buffer.
 *
 * @param psbBytes - The raw PSB bytes to compress.
 * @param level    - Compression level 0–9 (default 9).
 * @returns MDF-wrapped buffer: 8-byte header + compressed payload.
 */
export function compressMDF(psbBytes: Uint8Array, level?: number): Uint8Array {
  // Compress the payload
  const compressed = deflateSync(psbBytes, { level: (level ?? 9) as 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 });

  // Build 8-byte header: "mdf\0" + decompressed length (uint32 LE)
  const header = new Uint8Array(8);
  header[0] = MDF_SIG[0]; // 'm'
  header[1] = MDF_SIG[1]; // 'd'
  header[2] = MDF_SIG[2]; // 'f'
  header[3] = 0x00;       // '\0'
  const dv = new DataView(header.buffer, header.byteOffset, header.byteLength);
  dv.setUint32(4, psbBytes.length, true); // little-endian

  // Concatenate header + compressed payload
  const result = new Uint8Array(header.length + compressed.length);
  result.set(header, 0);
  result.set(compressed, header.length);
  return result;
}
