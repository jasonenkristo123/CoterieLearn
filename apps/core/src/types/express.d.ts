export interface AuthUser {
    id: string;
    role: 'USER' | 'ADMIN';
}

declare global {
    namespace Express {
        interface Request {
            user?: AuthUser
        }
    }
}