import { Storage } from "@google-cloud/storage";
import { createReadStream } from "node:fs";
import { rm, stat, unlink } from "node:fs/promises";
import { join } from "node:path";
import { config } from "./config";

export interface VideoByteRange {
  start: number;
  end: number;
}

const bucket =
  config.videoStorageDriver === "gcs" && config.gcsBucket
    ? new Storage().bucket(config.gcsBucket)
    : null;

export async function persistVideo(
  filePath: string,
  fileName: string,
  contentType: string,
): Promise<void> {
  if (!bucket) {
    return;
  }

  await bucket.upload(filePath, {
    destination: fileName,
    metadata: { contentType },
  });
  await unlink(filePath);
}

export function getVideoStorageUri(fileName: string): string | null {
  return bucket && config.gcsBucket
    ? `gs://${config.gcsBucket}/${fileName}`
    : null;
}

export async function removeVideo(fileName: string): Promise<void> {
  if (bucket) {
    await bucket.file(fileName).delete({ ignoreNotFound: true });
    return;
  }

  await rm(join(config.videoStorageDir, fileName), { force: true });
}

export async function getVideoSize(fileName: string): Promise<number | null> {
  if (!bucket) {
    try {
      return (await stat(join(config.videoStorageDir, fileName))).size;
    } catch (error) {
      if (isFileNotFound(error)) {
        return null;
      }
      throw error;
    }
  }

  const file = bucket.file(fileName);
  const [exists] = await file.exists();
  if (!exists) {
    return null;
  }

  const [metadata] = await file.getMetadata();
  const size = Number(metadata.size);
  if (!Number.isSafeInteger(size) || size < 0) {
    throw new Error(`Invalid size metadata for stored video: ${fileName}`);
  }
  return size;
}

export function createVideoReadStream(
  fileName: string,
  range?: VideoByteRange,
): NodeJS.ReadableStream {
  if (bucket) {
    const file = bucket.file(fileName);
    return range ? file.createReadStream(range) : file.createReadStream();
  }

  return createReadStream(join(config.videoStorageDir, fileName), range);
}

function isFileNotFound(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    error.code === "ENOENT"
  );
}
