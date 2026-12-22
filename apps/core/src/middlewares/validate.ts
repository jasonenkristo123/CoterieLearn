import { NextFunction, Request, Response } from "express";
import { ZodType } from "zod";

interface ValidationsSchema {
    body?: ZodType;
    params?: ZodType;
    query?: ZodType;
}

export function validate(schema: ValidationsSchema) {
    return (req: Request, res: Response, next: NextFunction) => {
        const validated: Record<string, unknown> = {};
        
        if (schema.body) {
            const parseBody = schema.body.parse(req.body);
            req.body = parseBody;
            validated.body = parseBody;
        }

        if (schema.params) {
            validated.params = schema.params.parse(req.params);
        }

        if (schema.query) {
            validated.query = schema.query.parse(req.query);
        }

        res.locals.validated = validated;
        next()
    }
}