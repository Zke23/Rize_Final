import { tmpdir } from "node:os";
import { resolve } from "node:path";
import dotenv from "dotenv";

dotenv.config({ path: resolve(__dirname, "../../../.env") });

const videoStorageDriver = process.env.VIDEO_STORAGE_DRIVER ?? "local";
if (videoStorageDriver !== "local" && videoStorageDriver !== "gcs") {
  throw new Error("VIDEO_STORAGE_DRIVER must be either local or gcs");
}

const gcsBucket = process.env.GCS_BUCKET;
if (videoStorageDriver === "gcs" && !gcsBucket) {
  throw new Error("GCS_BUCKET is required when VIDEO_STORAGE_DRIVER is gcs");
}

function requiredEnv(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return value;
}

export const config = {
  port: Number(process.env.PORT ?? process.env.API_PORT ?? 3000),
  databaseUrl: requiredEnv("DATABASE_URL"),
  redisUrl: process.env.REDIS_URL,
  videoStorageDir: process.env.VIDEO_STORAGE_DIR ?? resolve(__dirname, "../../../uploads"),
  videoStorageDriver,
  videoUploadDir:
    videoStorageDriver === "gcs"
      ? tmpdir()
      : process.env.VIDEO_STORAGE_DIR ?? resolve(__dirname, "../../../uploads"),
  gcsBucket,
  googleCloudProject: process.env.GOOGLE_CLOUD_PROJECT,
  googleCloudLocation: process.env.GOOGLE_CLOUD_LOCATION ?? "global",
  vertexAiModel: process.env.VERTEX_AI_MODEL ?? "gemini-3.8-flash",
};
