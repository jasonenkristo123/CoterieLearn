import argon2 from 'argon2'
import crypto from 'crypto'
import { AuthUser } from '../../types/express.js';
import jwt from 'jsonwebtoken'
import { env } from '../../config/env.js';
import { Response } from 'express';

export const ACCESS_COOKIE_NAME = '__coterie_access';
export const REFRESH_COOKIE_NAME = '__coterie_refresh';
export const ACCESS_TOKEN_TTL_MS = 15 * 1000 * 60;
export const REFRESH_TOKEN_TTL_MS = 7 * 60 * 60 * 1000 * 24;
const isProd = env.NODE_ENV === 'production';
const baseOptions = {
    httpOnly: true,
    secure: isProd,
    sameSite: (isProd ? 'none' : 'lax') as 'none' | 'lax',
}

export async function hashPassword(password: string): Promise<string> {
    return argon2.hash(password, {
        type: argon2.argon2id
    })
}

export async function verifyPassword(hash: string, password: string): Promise<Boolean> {
    return argon2.verify(hash, password);
}

export function generateRefreshToken(): string {
    return crypto.randomBytes(32).toString('hex');
}

export function hashToken(rawToken: string): string {
    return crypto.createHash('sha256').update(rawToken).digest('hex');
}

export function signAccessToken(user: AuthUser): string {
    return jwt.sign({
        sub: user.id,
        role: user.role,
    }, env.JWT_ACCESS_SECRET, {
        expiresIn: '15m',
    });
}

export function verifyAccessToken(token: string): AuthUser {
    const payload = jwt.verify(token, env.JWT_ACCESS_SECRET) as jwt.JwtPayload;

    if (typeof payload.sub !== 'string' || (payload.role !== 'USER' && payload.role !== 'ADMIN')) {
        throw new Error('invalid token payload');
    }

    return {
        id: payload.sub,
        role: payload.role
    }
}

export function setAuthCookies(res: Response, accessToken: string, refreshToken: string) {
    res.cookie(ACCESS_COOKIE_NAME, accessToken, {
        ...baseOptions,
        maxAge: ACCESS_TOKEN_TTL_MS,
        path: '/',
    });

    res.cookie(REFRESH_COOKIE_NAME, refreshToken, {
        ...baseOptions,
        maxAge: REFRESH_TOKEN_TTL_MS,
        path: '/api/auth',
    });
}

export function clearAuthCookies(res: Response) {
    res.clearCookie(ACCESS_COOKIE_NAME, {
        ...baseOptions,
        path: '/',
    });

    res.clearCookie(REFRESH_COOKIE_NAME, {
        ...baseOptions,
        path: '/api/auth',
    });
}