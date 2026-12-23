import express, { NextFunction, Request, Response } from 'express'
import helmet from 'helmet'
import cors from "cors"
import { env } from './config/env.js'
import cookieParser from 'cookie-parser'
import { rateLimit } from 'express-rate-limit'
import { pool } from './db/index.js'
import { redis } from './config/redis.js'
import { httpLogger } from './config/logger.js'
import { csrfProtection, issueCsrfToken } from './middlewares/csrf.js'
import { errorHandler } from './middlewares/errorHandler.js'
import z from 'zod'
import { validate } from './middlewares/validate.js'

export const app = express()

if (env.NODE_ENV === 'production') {
    app.set('trust proxy', 1);
}

app.use(helmet());
app.use(cors({
    origin: env.WEB_ORIGIN,
    credentials: true,
}));

app.use(express.json({
    limit: '100kb'
}));

app.use(cookieParser());
app.use(httpLogger);
app.use(rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 300,
    standardHeaders: 'draft-8',
    legacyHeaders: false
}))

app.get("/", (req: Request, res: Response) => {
    res.send("Hello World!")
})

app.get("/health", async (_req: Request, res: Response) => {
    try {
        await Promise.all([pool.query("select 1"), redis.ping()]);
        res.status(200).json({
            status: 'ok',
            services: {
                postgres: 'up',
                redis: 'up',
            }
        })
    } catch (error) {
        res.status(503).json({
            status: 'down',
            error: error instanceof Error ? error.message : "Health check failed"
        })
    }
})

app.get('/api/csrf-token', issueCsrfToken);

app.use(csrfProtection);

const testSchema = z.object({
    name: z.string().min(2),
}).strict()

app.post('/api/_test-security', validate({ body: testSchema}), (req: Request, res: Response) => {
    res.status(200).json({
        ok: true,
        received: req.body,
        cookies: req.cookies
    })
} )

app.use(errorHandler);

