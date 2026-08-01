/**
 * The authentication seam.
 *
 * Today there is one local owner and no login, so the resolver returns a fixed
 * id. Every route still reads the user from here rather than assuming one,
 * which means adding real sessions is a change to this file and nothing else.
 */

import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { ApiError } from './errors.js';

/** Resolves the acting user for a request, or throws to reject it. */
export type UserResolver = (req: Request) => Promise<string> | string;

/** Single-user mode: every request acts as the seeded local owner. */
export function singleUserResolver(userId: string): UserResolver {
  return () => userId;
}

export function attachUser(resolve: UserResolver): RequestHandler {
  return (req: Request, res: Response, next: NextFunction): void => {
    void Promise.resolve(resolve(req))
      .then((userId) => {
        res.locals.userId = userId;
        next();
      })
      .catch(next);
  };
}

/**
 * Reads the resolved user. Throwing rather than defaulting is deliberate: a
 * route reachable without a user is a routing mistake, and silently falling
 * back to an owner id would turn that mistake into a data leak once there is
 * more than one user.
 */
export function currentUserId(res: Response): string {
  const userId: unknown = res.locals.userId;
  if (typeof userId !== 'string') {
    throw new ApiError(401, 'unauthenticated', 'no user associated with this request');
  }
  return userId;
}
