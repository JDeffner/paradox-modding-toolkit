import { parentPort, workerData } from "node:worker_threads";
import { open } from "node:fs/promises";
import { createHash } from "node:crypto";
import { extname } from "node:path";
import { inspectBank, inspectBink, inspectFont, MAX_MEDIA_BYTES } from "./formats";
import { decodeBankSample, type DecodeBankSampleOptions } from "./decode";

export type MediaJob =
  | { type: "inspect"; file: string }
  | { type: "decode"; options: Omit<DecodeBankSampleOptions, "signal">; expectedHash: string };

async function readBounded(file: string): Promise<Buffer> {
  const handle = await open(file, "r");
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size > MAX_MEDIA_BYTES)
      throw new Error("Media inspection supports files up to 512 MiB.");
    const bytes = Buffer.alloc(stat.size);
    let at = 0;
    while (at < bytes.length) {
      const { bytesRead } = await handle.read(bytes, at, bytes.length - at, at);
      if (!bytesRead) throw new Error("The media file changed while reading. Refresh its preview.");
      at += bytesRead;
    }
    if ((await handle.read(Buffer.alloc(1), 0, 1, at)).bytesRead)
      throw new Error("The media file changed while reading. Refresh its preview.");
    return bytes;
  } finally {
    await handle.close();
  }
}

const abort = new AbortController();
parentPort?.on("message", (message: unknown) => {
  if (message === "cancel") abort.abort();
});
async function run(job: MediaJob): Promise<unknown> {
  if (job.type === "decode") {
    return decodeBankSample({ ...job.options, expectedHash: job.expectedHash, signal: abort.signal });
  }
  const bytes = await readBounded(job.file);
  const ext = extname(job.file).toLowerCase();
  const info =
    ext === ".bank" ? inspectBank(bytes) : ext === ".bk2" ? inspectBink(bytes) : inspectFont(bytes);
  return { info, hash: createHash("sha256").update(bytes).digest("hex") };
}
void run(workerData as MediaJob)
  .then(
    (value) => parentPort?.postMessage({ ok: true, value }),
    (error: unknown) =>
      parentPort?.postMessage({ ok: false, error: error instanceof Error ? error.message : String(error) })
  )
  .finally(() => parentPort?.close());
