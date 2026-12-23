import crypto from "node:crypto"
import { env } from "../config/env.js";
import { NextFunction, Request, Response } from "express";
import { AppError } from "../utils/appError.js";

const CSRF_COOKIE_NAME = '__coterie_csrf';
const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

function signToken(token: string): string {
    return crypto.createHmac('sha256', env.CSRF_SECRET).update(token).digest('hex');
}

// for check the signature
function safeEqual(a: string, b: string): boolean {
    const bufA = Buffer.from(a);
    const bufB = Buffer.from(b);

    if (bufA.length !== bufB.length) return false;
    return crypto.timingSafeEqual(bufA, bufB);
}

export function issueCsrfToken(_req: Request, res: Response) {
    const token = crypto.randomBytes(32).toString("hex");
    const signature = signToken(token);
    const isProd = env.NODE_ENV === "production";

    res.cookie(CSRF_COOKIE_NAME, `${token}.${signature}`, {
        httpOnly: true,
        secure: isProd,
        sameSite: isProd ? "none" : "lax",
        path: "/",
        maxAge: 24 * 60 * 60 * 1000
    });

    res.status(200).json({
        csrfToken: token
    });
}

export function csrfProtection(req: Request, res: Response, next: NextFunction) {
    if (SAFE_METHODS.has(req.method) || req.path.startsWith('/api/webhooks/')) {
        return next();
    }

    const origin = req.headers.origin;

    if (origin && origin !== env.WEB_ORIGIN) {
        return next(new AppError(403, 'Invalid request origin', 'INVALID_ORIGIN'))
    }

    const rawCookie = req.cookies?.[CSRF_COOKIE_NAME];
    const headerToken = req.headers['x-csrf-token'];

    if (typeof rawCookie !== 'string' || typeof headerToken !== 'string') {
        return next(new AppError(403, 'Missing CSRF Token', 'CSRF_MISSING'));
    }

    const [cookieToken, cookieSig] = rawCookie.split('.');

    if (!cookieToken || !cookieSig) {
        return next(new AppError(403, 'Malformed CSRF Token', 'CSRF_INVALID'));
    }

    const expectedSig = signToken(headerToken);

    if (!safeEqual(cookieToken, headerToken) || !safeEqual(cookieSig, expectedSig)) {
        return next(new AppError(403, 'Invalid CSRF Token', 'CSRF_INVALID'));
    }

    next();
}