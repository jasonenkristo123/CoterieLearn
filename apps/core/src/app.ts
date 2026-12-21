import express, { NextFunction, Request, Response } from 'express' 
import helmet from 'helmet'
import cors from "cors"
import { env } from './config/env.js'
import cookieParser from 'cookie-parser'
import { rateLimit } from 'express-rate-limit'
import { pool } from './db/index.js'
import { redis } from './config/redis.js'
import { requestLogger } from './middlewares/requestLogger.js'

export const app = express()

app.use(helmet());
app.use(cors({
    origin: env.WEB_ORIGIN,
    credentials: true,
}));

app.use(express.json({
    limit: '100kb'
}));

app.use(cookieParser());
app.use(requestLogger);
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

app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    console.error("[Unhandled Error]", err);
    res.status(500).json({
        message: "Internal server error"
    })
})
