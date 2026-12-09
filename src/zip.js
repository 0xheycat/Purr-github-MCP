const EOCD_SIGNATURE = 0x06054b50;
const CD_SIGNATURE = 0x02014b50;
const LFH_SIGNATURE = 0x04034b50;
const utf8Decoder = new TextDecoder('utf-8', { fatal: false });

async function inflateRaw(compressedBytes) {
  const stream = new Blob([compressedBytes]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  const buffer = await new Response(stream).arrayBuffer();
  return new Uint8Array(buffer);
}

function findEocdOffset(view) {
  const minOffset = Math.max(0, view.byteLength - 65_557);
  for (let offset = view.byteLength - 22; offset >= minOffset; offset -= 1) {
    if (view.getUint32(offset, true) === EOCD_SIGNATURE) {
      return offset;
    }
  }
  throw new Error('Invalid ZIP archive: end-of-central-directory record not found.');
}

export async function extractZipEntries(zipBytes) {
  const bytes = zipBytes instanceof Uint8Array ? zipBytes : new Uint8Array(zipBytes);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.byteLength < 22) {
    throw new Error('Invalid ZIP archive: file is too small.');
  }

  const eocdOffset = findEocdOffset(view);
  const entryCount = view.getUint16(eocdOffset + 10, true);
  const centralDirOffset = view.getUint32(eocdOffset + 16, true);

  const entries = [];
  let cursor = centralDirOffset;

  for (let i = 0; i < entryCount; i += 1) {
    if (cursor + 46 > bytes.byteLength || view.getUint32(cursor, true) !== CD_SIGNATURE) {
      throw new Error('Invalid ZIP archive: corrupt central directory.');
    }
    const compressionMethod = view.getUint16(cursor + 10, true);
    const compressedSize = view.getUint32(cursor + 20, true);
    const fileNameLen = view.getUint16(cursor + 28, true);
    const extraLen = view.getUint16(cursor + 30, true);
    const commentLen = view.getUint16(cursor + 32, true);
    const localHeaderOffset = view.getUint32(cursor + 42, true);

    const nameBytes = bytes.subarray(cursor + 46, cursor + 46 + fileNameLen);
    const name = utf8Decoder.decode(nameBytes);
    cursor += 46 + fileNameLen + extraLen + commentLen;

    if (name.endsWith('/')) continue;

    if (localHeaderOffset + 30 > bytes.byteLength || view.getUint32(localHeaderOffset, true) !== LFH_SIGNATURE) {
      throw new Error(`Invalid ZIP archive: corrupt local file header for "${name}".`);
    }
    const localNameLen = view.getUint16(localHeaderOffset + 26, true);
    const localExtraLen = view.getUint16(localHeaderOffset + 28, true);
    const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
    const dataEnd = dataStart + compressedSize;
    if (dataEnd > bytes.byteLength) {
      throw new Error(`Invalid ZIP archive: truncated entry "${name}".`);
    }

    const rawData = bytes.subarray(dataStart, dataEnd);
    let data;
    if (compressionMethod === 0) {
      data = rawData;
    } else if (compressionMethod === 8) {
      data = await inflateRaw(rawData);
    } else {
      throw new Error(`Unsupported ZIP compression method (${compressionMethod}) for "${name}".`);
    }

    entries.push({ name, data });
  }

  return entries;
}
