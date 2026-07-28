// Turning a drop into files, folders included (DESIGN.md §4.7 "Folder upload").
//
// **Why this exists at all.** `DataTransfer.files` is not enough for a folder: dropping one puts a single
// entry in that list with the directory's name and a size of zero, so uploading it would produce one empty
// file called `Holiday` and silently lose everything inside. The tree is only reachable through
// `webkitGetAsEntry()`, which has to be walked.
//
// The name is the browsers' fault, not ours: `webkitGetAsEntry` and `webkitRelativePath` are the prefixed
// names every engine actually ships, standardised or not, and there is no unprefixed equivalent to prefer.
//
// The files this produces carry `webkitRelativePath` in the same shape `<input webkitdirectory>` produces —
// `Holiday/2024/IMG_0431.jpg` — so the drop path and the picker path hand the page identical input and it
// needs one code path for both.

/** The slice of the entry API this uses. Declared rather than imported: the DOM lib types it only partly. */
interface FileSystemEntryLike {
  isFile: boolean;
  isDirectory: boolean;
  name: string;
  fullPath: string;
}

interface FileSystemFileEntryLike extends FileSystemEntryLike {
  file: (onSuccess: (file: File) => void, onError?: (error: unknown) => void) => void;
}

interface FileSystemDirectoryReaderLike {
  readEntries: (
    onSuccess: (entries: FileSystemEntryLike[]) => void,
    onError?: (error: unknown) => void,
  ) => void;
}

interface FileSystemDirectoryEntryLike extends FileSystemEntryLike {
  createReader: () => FileSystemDirectoryReaderLike;
}

/**
 * A `File` with the path it was found at, matching what `<input webkitdirectory>` gives.
 *
 * Attached rather than returned alongside, because the whole point is that the caller cannot tell the two
 * sources apart. `webkitRelativePath` is read-only on a real File, so a plain assignment silently does
 * nothing — it has to be defined.
 */
function withRelativePath(file: File, relativePath: string): File {
  Object.defineProperty(file, 'webkitRelativePath', {
    value: relativePath,
    configurable: true,
    enumerable: true,
  });
  return file;
}

function readFile(entry: FileSystemFileEntryLike): Promise<File | null> {
  return new Promise((resolve) => {
    entry.file(
      (file) => resolve(file),
      // A file that cannot be read is skipped rather than failing the whole drop: the usual cause is a
      // permission the browser will not grant for one item, and losing the other 199 over it is worse.
      () => resolve(null),
    );
  });
}

/**
 * Every entry in one directory.
 *
 * `readEntries` is specified to return results **in batches** and to signal the end with an empty array —
 * so a single call is a bug that quietly truncates a large folder at whatever the engine's batch size
 * happens to be (100 in Chromium). It has to be called until it answers empty.
 */
function readDirectory(reader: FileSystemDirectoryReaderLike): Promise<FileSystemEntryLike[]> {
  return new Promise((resolve) => {
    const all: FileSystemEntryLike[] = [];
    function next() {
      reader.readEntries((batch) => {
        if (batch.length === 0) {
          resolve(all);
          return;
        }
        all.push(...batch);
        next();
      }, () => resolve(all));
    }
    next();
  });
}

/** How deep a dropped tree may go before we stop descending. */
const MAX_DEPTH = 32;

async function collectEntry(
  entry: FileSystemEntryLike,
  prefix: string,
  depth: number,
  out: File[],
): Promise<void> {
  if (depth > MAX_DEPTH) return;

  if (entry.isFile) {
    const file = await readFile(entry as FileSystemFileEntryLike);
    if (file) out.push(withRelativePath(file, prefix ? `${prefix}/${entry.name}` : entry.name));
    return;
  }

  if (!entry.isDirectory) return;
  const children = await readDirectory((entry as FileSystemDirectoryEntryLike).createReader());
  const childPrefix = prefix ? `${prefix}/${entry.name}` : entry.name;
  for (const child of children) {
    await collectEntry(child, childPrefix, depth + 1, out);
  }
}

export interface DroppedContents {
  files: File[];
  /** True when at least one item was a directory — the page needs the folder-aware upload path then. */
  hasDirectories: boolean;
}

/**
 * Reads a drop into files, descending into any folders.
 *
 * Falls back to `dataTransfer.files` when the entry API isn't available, which keeps a plain multi-file
 * drop working on anything — the folder case is the one that needs the newer API, and a browser without it
 * simply cannot offer folder upload.
 *
 * The `DataTransferItemList` has to be read **synchronously**, before the first `await`: the browser
 * invalidates it once the drop event's handler yields, so a loop that awaited inside it would find the
 * items empty from the second one onward. That is why the entries are gathered first and walked after.
 */
export async function readDroppedContents(dataTransfer: DataTransfer): Promise<DroppedContents> {
  const items = Array.from(dataTransfer.items ?? []);
  const plainFiles = Array.from(dataTransfer.files ?? []);

  const entries: FileSystemEntryLike[] = [];
  for (const item of items) {
    if (item.kind !== 'file') continue;
    const getAsEntry = (item as DataTransferItem & { webkitGetAsEntry?: () => FileSystemEntryLike | null })
      .webkitGetAsEntry;
    const entry = typeof getAsEntry === 'function' ? getAsEntry.call(item) : null;
    if (entry) entries.push(entry);
  }

  if (entries.length === 0) return { files: plainFiles, hasDirectories: false };

  const hasDirectories = entries.some((entry) => entry.isDirectory);
  const files: File[] = [];
  for (const entry of entries) {
    await collectEntry(entry, '', 0, files);
  }

  // An entry walk that produced nothing while the plain list has files is a browser we didn't expect;
  // using what we can see beats refusing the drop.
  if (files.length === 0 && plainFiles.length > 0) return { files: plainFiles, hasDirectories: false };
  return { files, hasDirectories };
}
