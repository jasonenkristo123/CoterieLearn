import dotenv from 'dotenv'
import path from 'node:path'
import { defineConfig } from 'drizzle-kit'

dotenv.config({
    path: path.resolve(__dirname, '../../.env')
});

export default defineConfig({
    schema: './src/db/schema.ts',
    out: './src/db/migrations',
    dialect: 'postgresql',
    dbCredentials: {
        url: process.env.DATABASE_URL!,
    }
})