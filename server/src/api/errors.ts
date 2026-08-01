/**
 * A single error shape for every failure the API can produce, so clients have
 * one thing to parse rather than one per route.
 */

import type { NextFunction, Request, Response } from 'express';
import { ZodError } from 'zod';
import type { Logger } from '../logger.js';

export interface ApiErrorBody {
  error: {
    code: string;
    message: string;
    /** Present for validation failures: one entry per rejected field. */
    fields?: { path: string; message: string }[];
  };
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

export const notFound = (what: string): ApiError =>
  new ApiError(404, 'not_found', `${what} not found`);

export const badRequest = (message: string): ApiError =>
  new ApiError(400, 'bad_request', message);

/**
 * The route exists but this deployment cannot serve it — an API-only instance
 * asked to start a run, say. Distinct from 404 so a client can tell "you asked
 * for the wrong thing" from "ask somewhere else".
 */
export const unavailable = (message: string): ApiError =>
  new ApiError(503, 'unavailable', message);

/**
 * Body-parser rejects malformed or oversized payloads before any route runs,
 * with an http-errors style object rather than an ApiError. Those are the
 * client's fault, so they are translated instead of being reported as internal
 * failures.
 */
function clientFault(error: unknown): { status: number; code: string; message: string } | null {
  if (typeof error !== 'object' || error === null) return null;
  const candidate = error as { status?: unknown; statusCode?: unknown; type?: unknown };
  const status =
    typeof candidate.status === 'number'
      ? candidate.status
      : typeof candidate.statusCode === 'number'
        ? candidate.statusCode
        : null;
  if (status === null || status < 400 || status >= 500) return null;

  switch (candidate.type) {
    case 'entity.parse.failed':
      return { status, code: 'malformed_json', message: 'request body is not valid JSON' };
    case 'entity.too.large':
      return { status, code: 'payload_too_large', message: 'request body is too large' };
    default:
      return { status, code: 'bad_request', message: 'the request could not be processed' };
  }
}

/**
 * Terminal error handler. Anything that is not a deliberate ApiError or a
 * recognised client fault is a bug, so it is logged in full and reported as a
 * bare 500 rather than leaking an internal message to the client.
 */
export function errorHandler(log: Logger) {
  return (error: unknown, _req: Request, res: Response, next: NextFunction): void => {
    if (res.headersSent) {
      next(error);
      return;
    }

    if (error instanceof ZodError) {
      const body: ApiErrorBody = {
        error: {
          code: 'validation_failed',
          message: 'the request body did not validate',
          fields: error.issues.map((issue) => ({
            path: issue.path.join('.'),
            message: issue.message,
          })),
        },
      };
      res.status(400).json(body);
      return;
    }

    if (error instanceof ApiError) {
      res.status(error.status).json({ error: { code: error.code, message: error.message } });
      return;
    }

    const fault = clientFault(error);
    if (fault !== null) {
      res.status(fault.status).json({ error: { code: fault.code, message: fault.message } });
      return;
    }

    log.error({ error }, 'unhandled API error');
    res.status(500).json({ error: { code: 'internal_error', message: 'internal error' } });
  };
}
