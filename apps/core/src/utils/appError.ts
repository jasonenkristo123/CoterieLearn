
export class AppError extends Error {
    constructor(
        public readonly statusCode: number,
        public readonly message: string,
        public readonly code: string = "APP_ERROR",
        public readonly details?: unknown,
    ) {
        super(message)
        this.name = "AppError";
    }
}