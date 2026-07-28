// Covers the streaming ZIP writer (src/lib/zipStream.ts, DESIGN.md §4.8).
//
// Worth real tests rather than a smoke check, for two reasons. It is **hand-written rather than a
// dependency** (the reasoning is in that file's header), so nothing else is asserting that the bytes it
// emits are a valid archive — and the failure mode of getting a field wrong is an archive that opens
// *almost* correctly, or opens in one extractor and not another, which is exactly the kind of bug a
// household would find months later when they needed the backup.
//
// The other reason is `safePath`: an archive is the one thing this app hands out that a member's own
// filesystem acts on, so "cannot emit a path that escapes the extraction directory" is a security
// property and belongs in a test.
//
// Pure unit — no database, no Drive, no HTTP. It runs without `TEST_DATABASE_URL`
// (ARCHITECTURE.md §9 "Running the tests").
import { describe, expect, it } from 'vitest';
import { ZipWriter } from '@/lib/zipStream';

const LOCAL_HEADER = 0x04034b50;
const DATA_DESCRIPTOR = 0x08074b50;
const CENTRAL_ENTRY = 0x02014b50;
const END_OF_CENTRAL_DIRECTORY = 0x06054b50;

/** Collects everything the writer emits, and records the sink call order so streaming can be asserted. */
function collector() {
  const pieces: Buffer[] = [];
  return {
    pieces,
    sink: (bytes: Buffer) => {
      // Copied, because the writer reuses no buffer today but a test that would silently pass if it
      // started to is not a test.
      pieces.push(Buffer.from(bytes));
    },
    get bytes(): Buffer {
      return Buffer.concat(pieces);
    },
  };
}

async function* once(text: string): AsyncGenerator<Buffer> {
  yield Buffer.from(text, 'utf8');
}

/** Every offset in `archive` where `signature` appears. */
function findAll(archive: Buffer, signature: number): number[] {
  const found: number[] = [];
  for (let i = 0; i + 4 <= archive.length; i += 1) {
    if (archive.readUInt32LE(i) === signature) found.push(i);
  }
  return found;
}

/** The end-of-central-directory record, which is the last 22 bytes when there is no comment. */
function endRecord(archive: Buffer) {
  const offset = archive.length - 22;
  expect(archive.readUInt32LE(offset)).toBe(END_OF_CENTRAL_DIRECTORY);
  return {
    entriesOnDisk: archive.readUInt16LE(offset + 8),
    entriesTotal: archive.readUInt16LE(offset + 10),
    directorySize: archive.readUInt32LE(offset + 12),
    directoryOffset: archive.readUInt32LE(offset + 16),
  };
}

/** The file name out of a local header at `offset`. */
function localName(archive: Buffer, offset: number): string {
  const nameLength = archive.readUInt16LE(offset + 26);
  return archive.subarray(offset + 30, offset + 30 + nameLength).toString('utf8');
}

const MODIFIED = new Date('2026-07-28T14:35:20Z');

describe('ZipWriter', () => {
  it('writes a local header, the data, a data descriptor and a central directory entry', async () => {
    const out = collector();
    const zip = new ZipWriter(out.sink);
    await zip.addFile({ path: 'notes.txt', modifiedAt: MODIFIED, content: once('hello') });
    await zip.finish();

    const archive = out.bytes;
    expect(archive.readUInt32LE(0)).toBe(LOCAL_HEADER);
    expect(localName(archive, 0)).toBe('notes.txt');

    // Bit 3 set: the CRC and both sizes are zero in the header and real in the descriptor. Bit 11 set:
    // the name is UTF-8. Getting either wrong is how an extractor reads a zero-length file.
    const flags = archive.readUInt16LE(6);
    expect(flags & 0x0008).toBe(0x0008);
    expect(flags & 0x0800).toBe(0x0800);
    expect(archive.readUInt16LE(8)).toBe(0); // stored, not deflated
    expect(archive.readUInt32LE(14)).toBe(0); // CRC placeholder
    expect(archive.readUInt32LE(18)).toBe(0); // compressed size placeholder
    expect(archive.readUInt32LE(22)).toBe(0); // uncompressed size placeholder

    const dataOffset = 30 + 'notes.txt'.length;
    expect(archive.subarray(dataOffset, dataOffset + 5).toString('utf8')).toBe('hello');

    const descriptorOffset = dataOffset + 5;
    expect(archive.readUInt32LE(descriptorOffset)).toBe(DATA_DESCRIPTOR);
    // CRC-32 of "hello" is a published constant — asserting against a literal rather than against our own
    // implementation is the only way this test can catch a wrong polynomial or a missing final xor.
    expect(archive.readUInt32LE(descriptorOffset + 4)).toBe(0x3610a686);
    expect(archive.readUInt32LE(descriptorOffset + 8)).toBe(5);
    expect(archive.readUInt32LE(descriptorOffset + 12)).toBe(5);

    const end = endRecord(archive);
    expect(end.entriesTotal).toBe(1);
    expect(end.entriesOnDisk).toBe(1);
    expect(archive.readUInt32LE(end.directoryOffset)).toBe(CENTRAL_ENTRY);
    // The directory has to describe itself accurately or an extractor cannot find the entries.
    expect(end.directoryOffset + end.directorySize).toBe(archive.length - 22);
  });

  it('records the real CRC and size for content that arrives in several pieces', async () => {
    const out = collector();
    const zip = new ZipWriter(out.sink);
    async function* pieces(): AsyncGenerator<Buffer> {
      yield Buffer.from('hel', 'utf8');
      yield Buffer.from('lo', 'utf8');
    }
    await zip.addFile({ path: 'notes.txt', modifiedAt: MODIFIED, content: pieces() });
    await zip.finish();

    const archive = out.bytes;
    const descriptorOffset = findAll(archive, DATA_DESCRIPTOR)[0];
    // The whole point of the running CRC: split across chunks it must equal the one-shot value.
    expect(archive.readUInt32LE(descriptorOffset + 4)).toBe(0x3610a686);
    expect(archive.readUInt32LE(descriptorOffset + 8)).toBe(5);
  });

  it('keeps every entry in the central directory and points each at its own local header', async () => {
    const out = collector();
    const zip = new ZipWriter(out.sink);
    await zip.addFile({ path: 'a.txt', modifiedAt: MODIFIED, content: once('one') });
    await zip.addFile({ path: 'sub/b.txt', modifiedAt: MODIFIED, content: once('two') });
    await zip.finish();

    const archive = out.bytes;
    const end = endRecord(archive);
    expect(end.entriesTotal).toBe(2);

    // Walk the directory and check each entry's recorded offset really is a local header for that name.
    let cursor = end.directoryOffset;
    const named: string[] = [];
    for (let i = 0; i < end.entriesTotal; i += 1) {
      expect(archive.readUInt32LE(cursor)).toBe(CENTRAL_ENTRY);
      const nameLength = archive.readUInt16LE(cursor + 28);
      const extraLength = archive.readUInt16LE(cursor + 30);
      const commentLength = archive.readUInt16LE(cursor + 32);
      const name = archive.subarray(cursor + 46, cursor + 46 + nameLength).toString('utf8');
      const localOffset = archive.readUInt32LE(cursor + 42);
      expect(localName(archive, localOffset)).toBe(name);
      expect(archive.readUInt32LE(cursor + 20)).toBe(3); // size recorded for the extractor
      named.push(name);
      cursor += 46 + nameLength + extraLength + commentLength;
    }
    expect(named).toEqual(['a.txt', 'sub/b.txt']);
  });

  it('cannot emit a path that escapes the extraction directory', async () => {
    const out = collector();
    const zip = new ZipWriter(out.sink);
    await zip.addFile({ path: '../../etc/passwd', modifiedAt: MODIFIED, content: once('x') });
    await zip.addFile({ path: '/absolute/thing.txt', modifiedAt: MODIFIED, content: once('x') });
    await zip.addFile({ path: 'windows\\style\\path.txt', modifiedAt: MODIFIED, content: once('x') });
    await zip.addFile({ path: 'a/./b/../c.txt', modifiedAt: MODIFIED, content: once('x') });
    await zip.finish();

    const archive = out.bytes;
    const names = findAll(archive, LOCAL_HEADER).map((offset) => localName(archive, offset));
    expect(names).toEqual(['etc/passwd', 'absolute/thing.txt', 'windows/style/path.txt', 'a/b/c.txt']);
    for (const name of names) {
      expect(name.startsWith('/')).toBe(false);
      expect(name.split('/')).not.toContain('..');
    }
  });

  it('keeps ordinary punctuation and spaces in a name', async () => {
    // The regression this pins: an over-eager sanitiser once stripped spaces and hyphens, which renames a
    // member's files inside their own archive.
    const out = collector();
    const zip = new ZipWriter(out.sink);
    await zip.addFile({ path: 'Holiday 2024/IMG-0431 (edited).jpg', modifiedAt: MODIFIED, content: once('x') });
    await zip.finish();

    const archive = out.bytes;
    expect(localName(archive, 0)).toBe('Holiday 2024/IMG-0431 (edited).jpg');
  });

  it('disambiguates two files that resolve to one archive path', async () => {
    const out = collector();
    const zip = new ZipWriter(out.sink);
    await zip.addFile({ path: 'report.pdf', modifiedAt: MODIFIED, content: once('one') });
    await zip.addFile({ path: 'report.pdf', modifiedAt: MODIFIED, content: once('two') });
    await zip.addFile({ path: 'REPORT.PDF', modifiedAt: MODIFIED, content: once('three') });
    await zip.finish();

    const archive = out.bytes;
    const names = findAll(archive, LOCAL_HEADER).map((offset) => localName(archive, offset));
    // Collision detection folds case (a member extracting onto Windows or macOS would otherwise get one
    // file), but the name that goes *into* the archive keeps the casing they gave it — normalising it
    // would rename their file on the way out.
    expect(names).toEqual(['report.pdf', 'report (2).pdf', 'REPORT (3).PDF']);
  });

  it('skips an entry whose path sanitises to nothing rather than emitting a nameless one', async () => {
    const out = collector();
    const zip = new ZipWriter(out.sink);
    await zip.addFile({ path: '../..', modifiedAt: MODIFIED, content: once('x') });
    await zip.finish();

    const archive = out.bytes;
    expect(findAll(archive, LOCAL_HEADER)).toHaveLength(0);
    expect(endRecord(archive).entriesTotal).toBe(0);
  });

  it('writes a valid empty archive', async () => {
    const out = collector();
    await new ZipWriter(out.sink).finish();

    const archive = out.bytes;
    expect(archive).toHaveLength(22);
    const end = endRecord(archive);
    expect(end.entriesTotal).toBe(0);
    expect(end.directorySize).toBe(0);
    expect(end.directoryOffset).toBe(0);
  });

  it('clamps a pre-1980 date instead of wrapping it into a nonsense one', async () => {
    // MS-DOS dates start at 1980 and the year field is 7 bits. An unclamped 1970 wraps negative and an
    // extractor shows something absurd; clamping shows 1980, which is at least honestly the floor.
    const out = collector();
    const zip = new ZipWriter(out.sink);
    await zip.addFile({ path: 'old.txt', modifiedAt: new Date('1970-01-01T00:00:00Z'), content: once('x') });
    await zip.finish();

    const archive = out.bytes;
    const dosDate = archive.readUInt16LE(12);
    expect(dosDate >>> 9).toBe(0); // 1980 - 1980
    expect((dosDate >>> 5) & 0x0f).toBeGreaterThanOrEqual(1);
  });

  it('streams rather than buffering — every write reaches the sink before the next file starts', async () => {
    const seen: number[] = [];
    const zip = new ZipWriter((bytes) => {
      seen.push(bytes.length);
    });
    await zip.addFile({ path: 'a.txt', modifiedAt: MODIFIED, content: once('one') });
    const afterFirst = seen.length;
    await zip.addFile({ path: 'b.txt', modifiedAt: MODIFIED, content: once('two') });

    // The first file is entirely written — header, name, data, descriptor — before the second is touched.
    expect(afterFirst).toBe(4);
    expect(seen.length).toBeGreaterThan(afterFirst);
  });

  it('applies backpressure — an awaiting sink is awaited', async () => {
    const order: string[] = [];
    const zip = new ZipWriter(async () => {
      order.push('write-start');
      await Promise.resolve();
      order.push('write-end');
    });
    await zip.addFile({ path: 'a.txt', modifiedAt: MODIFIED, content: once('one') });

    // Never two starts in a row: the writer waits for each write to settle, which is what stops a fast
    // pool buffering a whole folder in the socket.
    for (let i = 1; i < order.length; i += 1) {
      if (order[i] === 'write-start') expect(order[i - 1]).toBe('write-end');
    }
  });
});
