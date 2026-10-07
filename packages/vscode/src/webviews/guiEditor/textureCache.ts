/**
 * Host-side texture resolution for the GUI editor.
 *
 * The webview never sees a .dds: the host resolves the engine's mod-relative
 * path (mod first, then the game folder, matching the game's own override),
 * decodes DDS to PNG with the bundled decoder, and writes the result into the
 * extension's global storage. The cache key is source path + mtime + byte size
 * (plus the decode cap), so re-exporting a texture invalidates it without any
 * explicit refresh.
 *
 * Bounded since G3.4. The cache is a folder in the user's global storage that
 * nothing else ever cleans up, and a vanilla window pulls in hundreds of
 * megabytes of decoded sprite once every texture on it is full size, so:
 *
 * - decoded bytes are counted and the least recently used are deleted past
 *   CACHE_BUDGET_BYTES;
 * - a caller that only needs a thumbnail says so and the decode is capped at
 *   THUMBNAIL_MAX_DIM, which is what keeps a future tree or inspector row from
 *   paying a 4096x4096 decode to draw 16 pixels.
 *
 * Recency is in-session; across sessions the order is write time, because
 * touching a file on every cache hit is a syscall per texture per re-layout and
 * a wrong eviction costs exactly one re-decode.
 *
 * `resolveFileAsync` is the same cache with the DECODE on a worker thread
 * (decodePool.ts). Everything that keeps the folder consistent stays here on
 * the one thread that owns it; only the read, the decode and the write move.
 * Use it wherever a panel answers a batch of texture requests: a big mod asks
 * for hundreds at once and the synchronous path spends all of that in the
 * extension host, where nothing else in VS Code can run.
 */
import * as fs from "fs";
import * as path from "path";
import { createHash, randomUUID } from "crypto";
import { convertImage } from "./decodeImage";
import { decodeOffThread, decodePoolAvailable } from "./decodePool";

/**
 * Longest edge of a thumbnail decode: the cap the plan sets for tree and
 * inspector rows, against full size for the canvas fills. Same number the DDS
 * hover previews use.
 */
export const THUMBNAIL_MAX_DIM = 256;

/**
 * Decoded PNGs kept on disk. Sized to hold a whole vanilla window's sprites
 * (window_character resolves ~200 textures) with room for a few more documents,
 * and small enough that a folder nobody ever looks at stays a nuisance rather
 * than a problem.
 */
const CACHE_BUDGET_BYTES = 64 * 1024 * 1024;

export interface TextureRoots {
  gamePath: string | null;
  modPath: string | null;
}

/** One decoded PNG on disk. `used` orders eviction: lowest goes first. */
interface CacheEntry {
  size: number;
  used: number;
}

export class GuiTextureCache {
  private readonly dir: string;
  private readonly roots: TextureRoots;
  private readonly budget: number;
  /** cache key -> absolute PNG path (or null: unresolvable / too large). */
  private readonly resolved = new Map<string, string | null>();
  /** cache key -> its file, for every PNG in the folder. Read from disk once. */
  private entries: Map<string, CacheEntry> | null = null;
  /** cache key -> the worker decode already running for it. */
  private readonly decoding = new Map<string, Promise<string | null>>();
  private bytes = 0;
  private clock = 0;
  private readonly sourceKeys = new Map<string, Set<string>>();
  private readonly generations = new Map<string, string>();

  constructor(storageDir: string, roots: TextureRoots, budgetBytes = CACHE_BUDGET_BYTES) {
    this.dir = path.join(storageDir, "guiTextures");
    this.roots = roots;
    this.budget = budgetBytes;
  }

  /** The one folder the webview needs read access to. */
  get cacheDir(): string {
    return this.dir;
  }

  /** Decoded bytes currently on disk (the number the budget bounds). */
  get cachedBytes(): number {
    this.index();
    return this.bytes;
  }

  /** Force a fresh decode even when an exporter preserves size and timestamps. */
  invalidateFile(abs: string): void {
    const identity = sourceIdentity(abs);
    this.generations.set(identity, randomUUID());
    for (const key of this.sourceKeys.get(identity) ?? []) {
      this.resolved.delete(key);
    }
    // Other panels share this folder and can still display the old PNG.
    // The existing budget eviction retires it after callers move to fresh keys.
    this.sourceKeys.delete(identity);
  }

  /**
   * Absolute path of the PNG for a mod-relative texture path, or null.
   *
   * `maxDim` caps the longest edge of the decode (THUMBNAIL_MAX_DIM for a
   * thumbnail, 0 for the canvas's full-size fill). It only bites on a DDS: a
   * source that is already a PNG is passed through, since decoding one back to
   * pixels to shrink it would cost more than the caller saves.
   */
  resolve(rel: string, maxDim = 0): string | null {
    const source = this.locate(rel, maxDim);
    if (!source) return null;
    return this.resolveSource(source, maxDim);
  }

  /** Same as `resolve` for a file the caller already located (the flag builder's roots are its own). */
  resolveFile(abs: string, maxDim = 0): string | null {
    const source = this.keyFor(abs, maxDim);
    if (!source) return null;
    return this.resolveSource(source, maxDim);
  }

  /**
   * `resolveFile` with the decode on a worker thread. A cache hit answers
   * without ever leaving this thread, and two callers asking for the same key
   * at once share the one decode rather than racing to write the same file.
   */
  async resolveFileAsync(abs: string, maxDim = 0): Promise<string | null> {
    const source = this.keyFor(abs, maxDim);
    if (!source) return null;
    if (!decodePoolAvailable()) return this.resolveSource(source, maxDim);

    const cached = this.resolved.get(source.key);
    if (cached !== undefined) {
      this.touch(source.key);
      return cached;
    }
    const running = this.decoding.get(source.key);
    if (running) return running;

    this.index();
    const out = this.fileFor(source.key);
    if (this.entries!.has(source.key) && fs.existsSync(out)) {
      this.touch(source.key);
      this.resolved.set(source.key, out);
      return out;
    }
    fs.mkdirSync(this.dir, { recursive: true });
    const job = decodeOffThread(source.abs, maxDim, out).then((size) => {
      this.decoding.delete(source.key);
      if (size === null) {
        // The pool answers null for a decode it could not run at all (a worker
        // that died mid-job), which is not the same as a texture that cannot
        // be decoded. Deciding that here would cache a wrong null for the
        // session, so the one thread that can tell the difference decides:
        // decode it here, slowly, and cache what that says.
        return this.resolveSource(source, maxDim);
      }
      this.record(source.key, size);
      this.resolved.set(source.key, out);
      this.evict();
      return out;
    });
    this.decoding.set(source.key, job);
    return job;
  }

  private resolveSource(source: { abs: string; key: string }, maxDim: number): string | null {
    const cached = this.resolved.get(source.key);
    if (cached !== undefined) {
      this.touch(source.key);
      return cached;
    }
    this.index();
    const out = this.fileFor(source.key);
    if (this.entries!.has(source.key) && fs.existsSync(out)) {
      this.touch(source.key);
      this.resolved.set(source.key, out);
      return out;
    }
    const png = convertImage(source.abs, maxDim);
    if (!png) {
      this.resolved.set(source.key, null);
      return null;
    }
    fs.mkdirSync(this.dir, { recursive: true });
    fs.writeFileSync(out, png);
    this.record(source.key, png.byteLength);
    this.resolved.set(source.key, out);
    this.evict();
    return out;
  }

  private fileFor(key: string): string {
    return path.join(this.dir, `${key}.png`);
  }

  /**
   * First root that has the file, with its content-identifying key.
   *
   * `rel` is read out of mod content (`texture =` scalars, event theme
   * references) or a webview message, so a value that resolves outside the
   * root — `..` segments, an absolute path — is refused rather than read:
   * without this, a hostile mod file could point the decoder at any
   * .png/.dds/.tga on the machine.
   */
  private locate(rel: string, maxDim: number): { abs: string; key: string } | null {
    if (path.isAbsolute(rel)) return null;
    for (const root of [this.roots.modPath, this.roots.gamePath]) {
      if (!root) continue;
      const abs = path.resolve(root, rel);
      const inside = path.relative(root, abs);
      if (inside === "" || inside.startsWith("..") || path.isAbsolute(inside)) continue;
      const source = this.keyFor(abs, maxDim);
      if (source) return source;
    }
    return null;
  }

  private keyFor(abs: string, maxDim: number): { abs: string; key: string } | null {
    let stat: fs.Stats;
    try {
      stat = fs.statSync(abs);
    } catch {
      return null;
    }
    const identity = sourceIdentity(abs);
    const key = createHash("sha1")
      .update(
        `${abs}|${stat.mtimeMs}|${stat.size}|${maxDim}${this.generations.has(identity) ? `|${this.generations.get(identity)}` : ""}`
      )
      .digest("hex")
      .slice(0, 20);
    const keys = this.sourceKeys.get(identity) ?? new Set<string>();
    keys.add(key);
    this.sourceKeys.set(identity, keys);
    return { abs, key };
  }

  /** What the folder already holds, read once per panel: name, size, write time. */
  private index(): void {
    if (this.entries) return;
    this.entries = new Map();
    let names: string[];
    try {
      names = fs.readdirSync(this.dir);
    } catch {
      return;
    }
    for (const name of names) {
      if (!name.endsWith(".png")) continue;
      try {
        const stat = fs.statSync(path.join(this.dir, name));
        this.entries.set(name.slice(0, -4), { size: stat.size, used: stat.mtimeMs });
        this.bytes += stat.size;
      } catch {
        /* raced with another window's eviction */
      }
    }
    // The clock starts past every mtime on disk, not at Date.now(): a file
    // written moments ago can carry an mtime a fraction ahead of the wall
    // clock (NTFS rounds), and a new decode stamped below it would never
    // evict it. Measured as a flaky "earlier session" test under load.
    let latest = 0;
    for (const e of this.entries.values()) if (e.used > latest) latest = e.used;
    this.clock = Math.max(Date.now(), Math.ceil(latest));
  }

  private record(key: string, size: number): void {
    // Re-recording happens when the file was deleted under us (another window's
    // eviction, a user clearing the folder): the old count has to go first.
    this.bytes -= this.entries!.get(key)?.size ?? 0;
    this.entries!.set(key, { size, used: ++this.clock });
    this.bytes += size;
  }

  private touch(key: string): void {
    const entry = this.entries?.get(key);
    if (entry) entry.used = ++this.clock;
  }

  /**
   * Delete least-recently-used PNGs until the folder is back inside its budget.
   * The last entry is never evicted: a single texture bigger than the whole
   * budget would otherwise be deleted the moment it was written and decoded
   * again on the next layout, forever.
   */
  private evict(): void {
    while (this.bytes > this.budget && this.entries!.size > 1) {
      let oldest: string | undefined;
      let oldestUsed = Infinity;
      for (const [key, entry] of this.entries!) {
        if (entry.used < oldestUsed) {
          oldest = key;
          oldestUsed = entry.used;
        }
      }
      if (!oldest) return;
      const entry = this.entries!.get(oldest)!;
      try {
        fs.unlinkSync(this.fileFor(oldest));
      } catch {
        /* already gone */
      }
      this.entries!.delete(oldest);
      this.bytes -= entry.size;
      // The memo hands out paths: dropping the file without dropping the memo
      // would leave the webview loading an image that is no longer there.
      this.resolved.delete(oldest);
    }
  }
}

function sourceIdentity(file: string): string {
  const absolute = path.resolve(file);
  return process.platform === "win32" ? absolute.toLowerCase() : absolute;
}
