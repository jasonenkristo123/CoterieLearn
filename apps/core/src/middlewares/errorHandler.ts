import { NextFunction, Request, Response } from "express";
import { ZodError } from "zod";
import { AppError } from "../utils/appError.js";
import { logger } from "../config/logger.js";

export function errorHandler(err: unknown, req: Request, res: Response, next: NextFunction) {
    if (err instanceof ZodError) {
        res.status(400).json({
            code: 'VALIDATION_ERROR',
            message: 'Invalid request payload',
            details: err.issues.map((issue) => ({
                path: issue.path.join('.'),
                message: issue.message
            })),
        });

        return;
    }

    if (err instanceof AppError) {
        res.status(err.statusCode).json({
            code: err.code,
            message: err.message,
            ...(err.details ? {
                details: err.details
            } : {}),
        });

        return;
    }

    logger.error({
        err,
        path: req.path,
        method: req.method
    }, 'Unhandled server error');

    res.status(500).json({
        code: "INTERNAL_SERVER_ERROR",
        message: 'Internal server error'
    });
}