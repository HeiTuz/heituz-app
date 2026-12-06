import { z } from 'zod';
import { clientPlatformSchema } from './auth.js';

export const memberRoleSchema = z.enum(['member', 'beta', 'admin']);
export type MemberRole = z.infer<typeof memberRoleSchema>;

export const memberStatusSchema = z.enum(['active', 'suspended', 'deleted']);
export type MemberStatus = z.infer<typeof memberStatusSchema>;

export const memberAuthMethodSchema = z.enum(['email', 'google', 'apple']);
export type MemberAuthMethod = z.infer<typeof memberAuthMethodSchema>;

export const memberProfileSchema = z.object({
  accountId: z.string().min(1),
  email: z.string().nullable(),
  displayName: z.string().min(1).max(60),
  role: memberRoleSchema,
  status: memberStatusSchema,
  providers: z.array(memberAuthMethodSchema),
  marketingAgreed: z.boolean(),
  adminNote: z.string().max(1000),
  createdAt: z.number(),
  updatedAt: z.number(),
  lastLoginAt: z.number(),
  lastPlatform: clientPlatformSchema.nullable(),
}).strict();
export type MemberProfile = z.infer<typeof memberProfileSchema>;

export const publicMemberSchema = memberProfileSchema.omit({ adminNote: true });
export type PublicMember = z.infer<typeof publicMemberSchema>;

export const emailRegisterSchema = z.object({
  email: z.string().trim().email().max(254),
  password: z.string().min(8).max(128),
  displayName: z.string().trim().min(1).max(60),
  platform: clientPlatformSchema.default('desktop'),
  marketingAgreed: z.boolean().default(false),
}).strict();

export const emailLoginSchema = z.object({
  email: z.string().trim().email().max(254),
  password: z.string().min(1).max(128),
  platform: clientPlatformSchema.default('desktop'),
}).strict();

export const updateProfileSchema = z.object({
  displayName: z.string().trim().min(1).max(60).optional(),
  marketingAgreed: z.boolean().optional(),
}).strict();

export const changePasswordSchema = z.object({
  currentPassword: z.string().min(1).max(128),
  newPassword: z.string().min(8).max(128),
}).strict();

export const adminUpdateMemberSchema = z.object({
  role: memberRoleSchema.optional(),
  displayName: z.string().trim().min(1).max(60).optional(),
  adminNote: z.string().max(1000).optional(),
}).strict();

export const adminCreditGrantSchema = z.object({
  amount: z.number().int().positive().max(1_000_000),
  reason: z.string().trim().min(1).max(200),
  expiresInDays: z.number().int().min(1).max(3650).default(90),
}).strict();

export const adminAuditLogSchema = z.object({
  logId: z.string(),
  at: z.number(),
  operatorId: z.string(),
  action: z.string(),
  targetAccountId: z.string().nullable(),
  detail: z.string(),
}).strict();
export type AdminAuditLog = z.infer<typeof adminAuditLogSchema>;
