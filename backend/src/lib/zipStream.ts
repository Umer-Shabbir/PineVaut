// A minimal streaming ZIP writer, for downloading a folder in one go (DESIGN.md §4.8,
// ARCHITECTURE.md §8 `GET /api/download/folder/:nodeId`).
//
// **Why this is here rather than a dependency.** AGENTS.md §10 says to ask before adding one, and the
// version of this problem PineVault actually has is small: the archive is written *once*, forwards, into
// an HTTP response, and its contents are already-compressed household files — photos, video, PDFs — so
// there is nothing for a compressor to win. That reduces the format to two record types and a CRC, which
// is the whole of this file. It is emphatically **not** a general-purpose zip library: it stores only,
// it never reads an archive, and it has no directory-entry or attribute handling beyond what a client
// needs to extract the files.
//
// This is not a §2 #9 ("don't roll your own crypto") case — nothing here is a security primitive. CRC-32
// is an integrity checksum the format mandates, not a defence against anything; the real integrity
// guarantee is upstream, where every chunk is proved against its own SHA-256 and GCM tag before a byte
// of it reaches this writer (`openChunk`, ARCHITECTURE.md §6).
//
// **The one design decision that matters: data descriptors.** A local file header wants the CRC and the
// sizes *before* the bytes, which a streaming writer cannot know — it would have to buffer each file
// whole, and a member's folder can be larger than this instance's 512 MB (ARCHITECTURE.md §9). So the
// general-purpose flag's bit 3 is set, the header's three fields go out as zero, and the real values
// follow the data in a descriptor. That is the standard streaming form and every mainstream extractor
// reads it.
//
// Zip64 is emitted per entry when a file needs it, and for the central directory whenever the archive
// gets large enough — a household backing up video will exceed 4 GiB, and an archive that silently
// truncated at that point would be the worst possible failure for a backup tool.

/** Local file header, data descriptor, central directory entry, end of central directory. */
const SIGNATURE = {
  localHeader: 0x04034b50,
  dataDescriptor: 0x08074b50,
  centralEntry: 0x02014b50,
  endOfCentralDirectory: 0x06054b50,
  zip64EndOfCentralDirectory: 0x06064b50,
  zip64Locator: 0x07064b50,
} as const;

/** Store only — no compression, for the reason in this file's header comment. */
const METHOD_STORE = 0;

/** Bit 3: sizes and CRC follow the data. Bit 11: the file name is UTF-8. */
const FLAG_DATA_DESCRIPTOR = 0x0008;
const FLAG_UTF8 = 0x0800;

/** "Made by" / "needed to extract" — 4.5 is the version that introduced Zip64. */
const VERSION_ZIP64 = 45;

const ZIP64_THRESHOLD = 0xffffffff;
const ZIP64_EXTRA_ID = 0x0001;

/** CRC-32, the polynomial the format specifies, with a lazily built table. */
let crcTable: Uint32Array | null = null;

function crc32Table(): Uint32Array {
  if (crcTable) return crcTable;
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  crcTable = table;
  return table;
}

/**
 * Running CRC-32, because the bytes arrive a chunk at a time and the value is only needed at the end.
 * Kept as a tiny class rather than a closure so the intent — "this is stateful, one per entry" — reads
 * from the call site.
 */
class Crc32 {
  private value = 0xffffffff;

  update(bytes: Buffer): void {
    const table = crc32Table();
    let crc = this.value;
    for (let i = 0; i < bytes.length; i += 1) crc = table[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
    this.value = crc;
  }

  digest(): number {
    return (this.value ^ 0xffffffff) >>> 0;
  }
}

/**
 * MS-DOS date and time, which is what a zip entry carries. Loses the seconds' odd bit and cannot go
 * before 1980 — both inherent to the format, and both clamped rather than allowed to wrap into a
 * nonsense date an extractor would show.
 */
function dosDateTime(date: Date): { time: number; date: number } {
  const year = Math.max(date.getFullYear(), 1980);
  return {
    time: (date.getHours() << 11) | (date.getMinutes() << 5) | (date.getSeconds() >> 1),
    date: ((year - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate(),
  };
}

interface DirectoryEntry {
  nameBytes: Buffer;
  crc: number;
  sizeBytes: number;
  offset: number;
  time: number;
  date: number;
}

/** Where the archive's bytes go. `Promise<void>` so a caller can apply backpressure. */
export type ZipSink = (bytes: Buffer) => Promise<void> | void;

export interface ZipEntryInput {
  /** Path inside the archive, forward-slashed and relative — `2024/Corfu/IMG_0431.jpg`. */
  path: string;
  modifiedAt: Date;
  /** Yields the file's plaintext in order. One chunk at a time is the point. */
  content: AsyncIterable<Buffer>;
}

/**
 * Writes a zip archive to `sink`, one entry at a time.
 *
 * Nothing is buffered beyond the chunk currently in hand and one 46-byte record per entry for the
 * central directory — so the peak memory is a chunk plus a few kilobytes per thousand files, whatever the
 * size of the archive.
 */
export class ZipWriter {
  private readonly entries: DirectoryEntry[] = [];
  private offset = 0;
  private readonly seen = new Set<string>();

  constructor(private readonly sink: ZipSink) {}

  private async write(bytes: Buffer): Promise<void> {
    await this.sink(bytes);
    this.offset += bytes.length;
  }

  /**
   * Makes a path safe to put in an archive.
   *
   * Backslashes, leading slashes, `..` segments and control characters are all removed — not because
   * anything in PineVault produces them (names come from `nodes.name`, which the API validates) but
   * because a zip is *extracted onto somebody's disk*, and an archive is the one thing this app hands out
   * that a member's own filesystem will act on. A path that escapes the extraction directory is the
   * classic zip-slip, and refusing to be able to emit one is cheaper than trusting every upstream.
   */
  private static safePath(path: string): string {
    const segments = path
      .split(/[\\/]+/)
      // Control characters only, and expressed by code point so the source carries no literal ones.
      // Spaces and punctuation are perfectly ordinary in a file name; stripping those would rename the
      // member's own files inside their own archive.
      .map((segment) =>
        [...segment]
          .filter((char) => {
            const code = char.codePointAt(0) ?? 0;
            return code > 31 && code !== 127;
          })
          .join('')
          .trim(),
      )
      .filter((segment) => segment.length > 0 && segment !== '.' && segment !== '..');
    return segments.join('/');
  }

  /** Keeps two files that resolve to one archive path from colliding — the same `(2)` idiom as the tree. */
  private uniquePath(path: string): string {
    if (!this.seen.has(path.toLowerCase())) {
      this.seen.add(path.toLowerCase());
      return path;
    }
    const slash = path.lastIndexOf('/');
    const directory = slash === -1 ? '' : path.slice(0, slash + 1);
    const name = path.slice(slash + 1);
    const dot = name.lastIndexOf('.');
    const stem = dot > 0 ? name.slice(0, dot) : name;
    const extension = dot > 0 ? name.slice(dot) : '';
    for (let n = 2; ; n += 1) {
      const candidate = `${directory}${stem} (${n})${extension}`;
      if (!this.seen.has(candidate.toLowerCase())) {
        this.seen.add(candidate.toLowerCase());
        return candidate;
      }
    }
  }

  async addFile(entry: ZipEntryInput): Promise<void> {
    const path = this.uniquePath(ZipWriter.safePath(entry.path));
    if (path.length === 0) return;

    const nameBytes = Buffer.from(path, 'utf8');
    const { time, date } = dosDateTime(entry.modifiedAt);
    const offset = this.offset;

    const header = Buffer.alloc(30);
    header.writeUInt32LE(SIGNATURE.localHeader, 0);
    header.writeUInt16LE(VERSION_ZIP64, 4);
    header.writeUInt16LE(FLAG_DATA_DESCRIPTOR | FLAG_UTF8, 6);
    header.writeUInt16LE(METHOD_STORE, 8);
    header.writeUInt16LE(time, 10);
    header.writeUInt16LE(date, 12);
    // CRC and both sizes are zero here and real in the descriptor below — that is what bit 3 means.
    header.writeUInt32LE(0, 14);
    header.writeUInt32LE(0, 18);
    header.writeUInt32LE(0, 22);
    header.writeUInt16LE(nameBytes.length, 26);
    header.writeUInt16LE(0, 28);
    await this.write(header);
    await this.write(nameBytes);

    const crc = new Crc32();
    let sizeBytes = 0;
    for await (const piece of entry.content) {
      crc.update(piece);
      sizeBytes += piece.length;
      await this.write(piece);
    }

    const digest = crc.digest();
    // A Zip64 data descriptor carries 8-byte sizes. Which one an extractor expects is decided by
    // whether the local header declared Zip64 — which, with bit 3 set, it cannot have — so the sizes are
    // written 8-byte only when they must be, matching what mainstream writers emit.
    const zip64 = sizeBytes > ZIP64_THRESHOLD;
    const descriptor = Buffer.alloc(zip64 ? 24 : 16);
    descriptor.writeUInt32LE(SIGNATURE.dataDescriptor, 0);
    descriptor.writeUInt32LE(digest, 4);
    if (zip64) {
      descriptor.writeBigUInt64LE(BigInt(sizeBytes), 8);
      descriptor.writeBigUInt64LE(BigInt(sizeBytes), 16);
    } else {
      descriptor.writeUInt32LE(sizeBytes, 8);
      descriptor.writeUInt32LE(sizeBytes, 12);
    }
    await this.write(descriptor);

    this.entries.push({ nameBytes, crc: digest, sizeBytes, offset, time, date });
  }

  /** Writes the central directory and the end record. Must be called exactly once, last. */
  async finish(): Promise<void> {
    const directoryOffset = this.offset;

    for (const entry of this.entries) {
      const needsZip64 = entry.sizeBytes > ZIP64_THRESHOLD || entry.offset > ZIP64_THRESHOLD;
      const extra = needsZip64 ? Buffer.alloc(4 + 24) : Buffer.alloc(0);
      if (needsZip64) {
        extra.writeUInt16LE(ZIP64_EXTRA_ID, 0);
        extra.writeUInt16LE(24, 2);
        extra.writeBigUInt64LE(BigInt(entry.sizeBytes), 4);
        extra.writeBigUInt64LE(BigInt(entry.sizeBytes), 12);
        extra.writeBigUInt64LE(BigInt(entry.offset), 20);
      }

      const record = Buffer.alloc(46);
      record.writeUInt32LE(SIGNATURE.centralEntry, 0);
      record.writeUInt16LE(VERSION_ZIP64, 4);
      record.writeUInt16LE(VERSION_ZIP64, 6);
      record.writeUInt16LE(FLAG_DATA_DESCRIPTOR | FLAG_UTF8, 8);
      record.writeUInt16LE(METHOD_STORE, 10);
      record.writeUInt16LE(entry.time, 12);
      record.writeUInt16LE(entry.date, 14);
      record.writeUInt32LE(entry.crc, 16);
      record.writeUInt32LE(needsZip64 ? ZIP64_THRESHOLD : entry.sizeBytes, 20);
      record.writeUInt32LE(needsZip64 ? ZIP64_THRESHOLD : entry.sizeBytes, 24);
      record.writeUInt16LE(entry.nameBytes.length, 28);
      record.writeUInt16LE(extra.length, 30);
      record.writeUInt16LE(0, 32);
      record.writeUInt16LE(0, 34);
      record.writeUInt16LE(0, 36);
      record.writeUInt32LE(0, 38);
      record.writeUInt32LE(needsZip64 ? ZIP64_THRESHOLD : entry.offset, 42);
      await this.write(record);
      await this.write(entry.nameBytes);
      if (extra.length > 0) await this.write(extra);
    }

    const directorySize = this.offset - directoryOffset;
    const needsZip64 =
      this.entries.length > 0xffff || directorySize > ZIP64_THRESHOLD || directoryOffset > ZIP64_THRESHOLD;

    if (needsZip64) {
      const record = Buffer.alloc(56);
      record.writeUInt32LE(SIGNATURE.zip64EndOfCentralDirectory, 0);
      record.writeBigUInt64LE(BigInt(44), 4); // size of this record, less its first 12 bytes
      record.writeUInt16LE(VERSION_ZIP64, 12);
      record.writeUInt16LE(VERSION_ZIP64, 14);
      record.writeUInt32LE(0, 16);
      record.writeUInt32LE(0, 20);
      record.writeBigUInt64LE(BigInt(this.entries.length), 24);
      record.writeBigUInt64LE(BigInt(this.entries.length), 32);
      record.writeBigUInt64LE(BigInt(directorySize), 40);
      record.writeBigUInt64LE(BigInt(directoryOffset), 48);
      await this.write(record);

      const locator = Buffer.alloc(20);
      locator.writeUInt32LE(SIGNATURE.zip64Locator, 0);
      locator.writeUInt32LE(0, 4);
      locator.writeBigUInt64LE(BigInt(directoryOffset + directorySize), 8);
      locator.writeUInt32LE(1, 16);
      await this.write(locator);
    }

    const end = Buffer.alloc(22);
    end.writeUInt32LE(SIGNATURE.endOfCentralDirectory, 0);
    end.writeUInt16LE(0, 4);
    end.writeUInt16LE(0, 6);
    end.writeUInt16LE(needsZip64 ? 0xffff : this.entries.length, 8);
    end.writeUInt16LE(needsZip64 ? 0xffff : this.entries.length, 10);
    end.writeUInt32LE(needsZip64 ? ZIP64_THRESHOLD : directorySize, 12);
    end.writeUInt32LE(needsZip64 ? ZIP64_THRESHOLD : directoryOffset, 16);
    end.writeUInt16LE(0, 20);
    await this.write(end);
  }
}

