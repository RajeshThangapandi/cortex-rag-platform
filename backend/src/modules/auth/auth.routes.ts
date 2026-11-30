import crypto from "crypto";
import { Router, Request, Response, NextFunction } from "express";
import bcrypt from "bcryptjs";
import { z } from "zod";
import { query, withTransaction } from "../../config/db";
import {
  authenticateJWT,
  signToken,
} from "../../middleware/auth.middleware";
import { AppError } from "../../middleware/error.middleware";

export const authRouter = Router();

const registerSchema = z.object({
  email: z.string().email().max(255).transform((v) => v.toLowerCase().trim()),
  password: z.string().min(8, "Password must be at least 8 characters").max(128),
  fullName: z.string().min(2, "Full name is required").max(255).trim(),
  workspaceName: z.string().min(2).max(100).optional(),
});

const loginSchema = z.object({
  email: z.string().email().transform((v) => v.toLowerCase().trim()),
  password: z.string().min(1, "Password is required"),
});

const updateProfileSchema = z.object({
  fullName: z.string().min(2).max(255).trim(),
});

function buildSlug(name: string): string {
  const base = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/(^-|-$)/g, "")
    .slice(0, 40);
  const suffix = crypto.randomBytes(3).toString("hex");
  return `${base || "workspace"}-${suffix}`;
}

authRouter.post(
  "/register",
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const parsed = registerSchema.parse(req.body);

      const existing = await query<{ id: string }>(
        "SELECT id FROM users WHERE email = $1",
        [parsed.email]
      );
      if ((existing.rowCount ?? 0) > 0) {
        throw new AppError(
          "An account with this email already exists.",
          409,
          "EMAIL_ALREADY_EXISTS"
        );
      }

      const passwordHash = await bcrypt.hash(parsed.password, 10);
      const userId = crypto.randomUUID();
      const workspaceId = crypto.randomUUID();
      const wsName =
        parsed.workspaceName || `${parsed.fullName.split(" ")[0]}'s Workspace`;
      const wsSlug = buildSlug(wsName);

      const { user, workspace } = await withTransaction(async (client) => {
        const userRes = await client.query(
          `INSERT INTO users (id, email, password_hash, full_name, role)
           VALUES ($1, $2, $3, $4, 'admin')
           RETURNING id, email, full_name, role, created_at`,
          [userId, parsed.email, passwordHash, parsed.fullName]
        );

        const wsRes = await client.query(
          `INSERT INTO workspaces (id, name, slug, owner_id, description)
           VALUES ($1, $2, $3, $4, $5)
           RETURNING id, name, slug, owner_id, description, created_at`,
          [
            workspaceId,
            wsName,
            wsSlug,
            userId,
            "Default AI workspace for documents, agents, and analytics",
          ]
        );

        return { user: userRes.rows[0], workspace: wsRes.rows[0] };
      });

      const token = signToken({
        userId: user.id,
        email: user.email,
        role: user.role,
        defaultWorkspaceId: workspace.id,
      });

      res.status(201).json({
        token,
        user: {
          id: user.id,
          email: user.email,
          fullName: user.full_name,
          role: user.role,
          createdAt: user.created_at,
        },
        workspaces: [workspace],
        activeWorkspace: workspace,
      });
    } catch (err) {
      next(err);
    }
  }
);

authRouter.post(
  "/login",
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const parsed = loginSchema.parse(req.body);

      const userRes = await query<{
        id: string;
        email: string;
        password_hash: string;
        full_name: string;
        role: string;
        created_at: string;
      }>(
        `SELECT id, email, password_hash, full_name, role, created_at
         FROM users WHERE email = $1`,
        [parsed.email]
      );

      if ((userRes.rowCount ?? 0) === 0) {
        throw new AppError(
          "Invalid email or password.",
          401,
          "INVALID_CREDENTIALS"
        );
      }

      const user = userRes.rows[0];
      const validPassword = await bcrypt.compare(
        parsed.password,
        user.password_hash
      );
      if (!validPassword) {
        throw new AppError(
          "Invalid email or password.",
          401,
          "INVALID_CREDENTIALS"
        );
      }

      const wsRes = await query(
        `SELECT id, name, slug, owner_id, description, created_at
         FROM workspaces WHERE owner_id = $1 ORDER BY created_at ASC`,
        [user.id]
      );

      let workspaces = wsRes.rows;
      if (workspaces.length === 0) {
        const wsId = crypto.randomUUID();
        const createdWs = await query(
          `INSERT INTO workspaces (id, name, slug, owner_id, description)
           VALUES ($1, $2, $3, $4, $5)
           RETURNING id, name, slug, owner_id, description, created_at`,
          [
            wsId,
            "Default Workspace",
            buildSlug("default"),
            user.id,
            "Auto-provisioned workspace",
          ]
        );
        workspaces = createdWs.rows;
      }

      const activeWorkspace = workspaces[0];
      const token = signToken({
        userId: user.id,
        email: user.email,
        role: user.role,
        defaultWorkspaceId: activeWorkspace.id,
      });

      res.json({
        token,
        user: {
          id: user.id,
          email: user.email,
          fullName: user.full_name,
          role: user.role,
          createdAt: user.created_at,
        },
        workspaces,
        activeWorkspace,
      });
    } catch (err) {
      next(err);
    }
  }
);

authRouter.get(
  "/me",
  authenticateJWT,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const userId = req.user!.userId;
      const userRes = await query(
        `SELECT id, email, full_name, role, created_at
         FROM users WHERE id = $1`,
        [userId]
      );
      if ((userRes.rowCount ?? 0) === 0) {
        throw new AppError("User account not found.", 404, "USER_NOT_FOUND");
      }

      const wsRes = await query(
        `SELECT id, name, slug, owner_id, description, created_at
         FROM workspaces WHERE owner_id = $1 ORDER BY created_at ASC`,
        [userId]
      );

      const user = userRes.rows[0];
      res.json({
        user: {
          id: user.id,
          email: user.email,
          fullName: user.full_name,
          role: user.role,
          createdAt: user.created_at,
        },
        workspaces: wsRes.rows,
        activeWorkspace: wsRes.rows[0] || null,
      });
    } catch (err) {
      next(err);
    }
  }
);

authRouter.patch(
  "/profile",
  authenticateJWT,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const parsed = updateProfileSchema.parse(req.body);
      const userId = req.user!.userId;

      const updated = await query(
        `UPDATE users
         SET full_name = $1, updated_at = NOW()
         WHERE id = $2
         RETURNING id, email, full_name, role, created_at, updated_at`,
        [parsed.fullName, userId]
      );

      if ((updated.rowCount ?? 0) === 0) {
        throw new AppError("User not found.", 404, "USER_NOT_FOUND");
      }

      const u = updated.rows[0];
      res.json({
        user: {
          id: u.id,
          email: u.email,
          fullName: u.full_name,
          role: u.role,
          createdAt: u.created_at,
          updatedAt: u.updated_at,
        },
      });
    } catch (err) {
      next(err);
    }
  }
);
