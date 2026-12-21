import { NextFunction, Request, Response } from "express";


export const requestLogger = (req: Request, res: Response, next: NextFunction) => {
    const start = performance.now();

    res.on('finish', () => {
        const end = performance.now();
        const durationMs = Math.round(end - start);

        console.log(
            `${req.method} ${req.originalUrl} ${durationMs}ms ${res.statusCode}`
        )
    })
    
    next()
}