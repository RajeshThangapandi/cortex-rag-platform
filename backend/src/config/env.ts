import path from "path";
import dotenv from "dotenv";
import { z } from "zod";

dotenv.config({ path: path.resolve(process.cwd(), ".env") });
dotenv.config({ path: path.resolve(process.cwd(), "../.env") });

const envSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  BACKEND_PORT: z.coerce.number().default(4000),
  DATABASE_URL: z
    .string()
    .default("postgresql://nexus:nexus_dev_password@localhost:5432/nexus_ai"),
  JWT_SECRET: z
    .string()
    .min(16)
    .default("nexus_ai_dev_jwt_secret_key_change_in_production_2026"),
  JWT_EXPIRES_IN: z.string().default("7d"),
  AI_SERVICE_URL: z.string().default("http://localhost:8000"),
  AI_SERVICE_INTERNAL_KEY: z.string().default("nexus_internal_service_key_dev"),
  CORS_ORIGIN: z.string().default("http://localhost:3000"),
  UPLOAD_DIR: z
    .string()
    .default(path.resolve(process.cwd(), "../storage/uploads")),
  MAX_FILE_SIZE_MB: z.coerce.number().default(20),
});

export const env = envSchema.parse(process.env);
