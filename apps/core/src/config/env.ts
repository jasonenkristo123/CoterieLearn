import dotenv from "dotenv"
import path from "node:path"
import z from "zod";

dotenv.config({
    path: path.resolve(__dirname, '../../../../.env')
});

const envSchema = z.object({
    NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
    CORE_PORT: z.coerce.number().default(4000),
    WEB_ORIGIN: z.string().url().default('http://localhost:3000'),
    DATABASE_URL: z.string().min(1),
    REDIS_URL: z.string().min(1),
    S3_ENDPOINT: z.string().url(),
    S3_REGION: z.string().min(1),
    S3_BUCKET: z.string().min(1),
    S3_ACCESS_KEY_ID: z.string().min(1),
    S3_SECRET_ACCESS_KEY: z.string().min(1),
    JWT_ACCESS_SECRET: z.string().min(32),
    ENCRYPTION_MASTER_KEY: z.string().min(32),
    WEBHOOK_SECRET: z.string().min(16),
})

export const env = envSchema.parse(process.env)
