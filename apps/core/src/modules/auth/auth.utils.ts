import argon2 from 'argon2'
import crypto from 'crypto'

export const ACCESS_COOKIE = '__coterie_access';
export const REFRESH_COOKIE = '__coterie_refresh';
export const ACCESS_TOKEN_TTL_MS = 15 * 1000 * 60;
export const REFRESH_TOKEN_TTL_MS = 7 * 60 * 60 * 1000 * 24;

export async function hashPassword(password: string): Promise<string> {
    return argon2.hash(password, {
        type: argon2.argon2id
    })
}

export async function verifyPassword(hash:string, password: string): Promise<Boolean> {
    return argon2.verify(hash, password);
}

export function generateRefreshToken(): string {
    return crypto.randomBytes(32).toString('hex');
}

export function hashToken(rawToken: string): string {
    return crypto.createHash('sha256').update(rawToken).digest('hex');
}
