import { NextFunction, Request, Response } from "express";
import jwt from "jsonwebtoken";
import { query } from "../config/db";
import { env } from "../config/env";
import { AppError } from "./error.middleware";

export interface AuthTokenPayload {
  userId: string;
  email: string;
  role: string;
  defaultWorkspaceId: string;
}

declare global {
  namespace Express {
    interface Request {
      user?: AuthTokenPayload;
      workspaceId?: string;
    }
  }
}

export function signToken(payload: AuthTokenPayload): string {
  return jwt.sign(payload, env.JWT_SECRET, {
    expiresIn: env.JWT_EXPIRES_IN as jwt.SignOptions["expiresIn"],
  });
}

export function authenticateJWT(
  req: Request,
  _res: Response,
  next: NextFunction
): void {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith("Bearer ")) {
    return next(
      new AppError("Authentication required. Missing Bearer token.", 401, "UNAUTHORIZED")
    );
  }

  const token = authHeader.slice("Bearer ".length).trim();
  try {
    const decoded = jwt.verify(token, env.JWT_SECRET) as AuthTokenPayload;
    req.user = decoded;
    next();
  } catch (_err) {
    return next(
      new AppError("Invalid or expired authentication token.", 401, "INVALID_TOKEN")
    );
  }
}

export async function verifyWorkspaceOwnership(
  req: Request,
  _res: Response,
  next: NextFunction
): Promise<void> {
  try {
    if (!req.user) {
      throw new AppError("Authentication required.", 401, "UNAUTHORIZED");
    }

    const candidateWorkspaceId =
      (req.headers["x-workspace-id"] as string) ||
      (req.params.workspaceId as string) ||
      (req.query.workspaceId as string) ||
      (req.body && req.body.workspaceId) ||
      req.user.defaultWorkspaceId;

    if (!candidateWorkspaceId) {
      throw new AppError("Workspace ID is required.", 400, "WORKSPACE_REQUIRED");
    }

    const result = await query<{ id: string }>(
      "SELECT id FROM workspaces WHERE id = $1 AND owner_id = $2",
      [candidateWorkspaceId, req.user.userId]
    );

    if (result.rowCount === 0) {
      throw new AppError(
        "Access denied: You do not own or have access to this workspace.",
        403,
        "FORBIDDEN_WORKSPACE"
      );
    }

    req.workspaceId = candidateWorkspaceId;
    next();
  } catch (err) {
    next(err);
  }
}
