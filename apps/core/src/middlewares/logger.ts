import pino from "pino"
import { env } from "../config/env.js"
import { pinoHttp } from "pino-http"

export const logger = pino({
    level: env.NODE_ENV === 'production' ? "info" : "debug",
    redact: {
        paths: [
            'req.headers.authorization',
            'req.headers.cookie',
            'req.headers["x-csrf-token"]',
            '*.password',
            '*.apiKey',
            '*.token'
        ],
        censor: "[REDACTED]",
    },
    ...(env.NODE_ENV !== "production" && {
        transport: {
            target: 'pino-pretty',
            options: {
                colorize: true,
                translateTime: 'HH:MM:ss',
                ignore: 'pid,hostname,'
            }
        }
    })
})

export const httpLogger = pinoHttp({
    logger,
    autoLogging: {
        ignore: (req) => req.url === "/health" || req.url === "/favicon.ico"
    },
    serializers: {
        req: (req) => ({
            method: req.method,
            url: req.url,
        }),
        res: (res) => ({
            statusCode: res.statusCode
        })
    },

    customSuccessMessage: (req, res, responseTime) => `${req.method} ${req.url} ${res.statusCode} (${responseTime})ms`,
    customErrorMessage: (req, res, err) => `${req.method} ${req.url} ${res.statusCode} - ${err.message}`,
})