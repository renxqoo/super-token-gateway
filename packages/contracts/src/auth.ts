import { z } from "zod";
import { settlementCurrencySchema } from "./billing.ts";
import { boundedHttpUrlSchema, hasControlChar } from "./url.ts";

export const userRoleSchema = z.enum(["USER", "SUPER_ADMIN"]);
export const oauthProviderSchema = z.enum(["github", "google"]);
export const sessionAudienceSchema = z.enum(["client", "admin"]);

export const normalizedEmailSchema = z.string().trim().toLowerCase().pipe(z.email().max(254));

const INTERNAL_ORIGIN = "https://internal.invalid";

export function isSafeReturnTo(value: string): boolean {
  if (
    !value.startsWith("/") ||
    value.startsWith("//") ||
    value.includes("\\") ||
    hasControlChar(value)
  ) {
    return false;
  }
  try {
    const parsed = new URL(value, INTERNAL_ORIGIN);
    return parsed.origin === INTERNAL_ORIGIN && !parsed.pathname.startsWith("//");
  } catch {
    return false;
  }
}

export const safeReturnToSchema = z
  .string()
  .min(1)
  .max(1024)
  .refine(isSafeReturnTo, "return_to must be a relative in-site path");

export const emailRegisterInputSchema = z
  .object({
    email: normalizedEmailSchema,
    password: z.string().min(8).max(128),
    name: z.string().trim().min(1).max(120),
    settlement_currency: settlementCurrencySchema.optional(),
    referral_code: z.string().trim().min(1).max(64).optional(),
  })
  .strict();

export type EmailRegisterInput = z.infer<typeof emailRegisterInputSchema>;

export const emailLoginInputSchema = z
  .object({
    email: normalizedEmailSchema,
    password: z.string().min(1).max(128),
  })
  .strict();

export type EmailLoginInput = z.infer<typeof emailLoginInputSchema>;

export const passwordResetRequestInputSchema = z
  .object({
    email: normalizedEmailSchema,
  })
  .strict();

export type PasswordResetRequestInput = z.infer<typeof passwordResetRequestInputSchema>;

export const passwordResetConfirmInputSchema = z
  .object({
    token: z.string().trim().min(16).max(256),
    new_password: z.string().min(8).max(128),
  })
  .strict();

export type PasswordResetConfirmInput = z.infer<typeof passwordResetConfirmInputSchema>;

export const emailVerifyConfirmInputSchema = z
  .object({
    token: z.string().trim().min(16).max(256),
  })
  .strict();

export type EmailVerifyConfirmInput = z.infer<typeof emailVerifyConfirmInputSchema>;

export const oauthStartQuerySchema = z
  .object({
    return_to: safeReturnToSchema.optional(),
    referral_code: z.string().trim().min(1).max(64).optional(),
  })
  .strict();

export type OAuthStartQuery = z.infer<typeof oauthStartQuerySchema>;

export const oauthCallbackQuerySchema = z.object({
  code: z.string().min(1).max(2048),
  state: z.string().min(16).max(256),
});

export type OAuthCallbackQuery = z.infer<typeof oauthCallbackQuerySchema>;

export const authUserSchema = z
  .object({
    id: z.uuid(),
    email: normalizedEmailSchema,
    email_verified: z.boolean(),
    name: z.string().max(120),
    avatar_url: boundedHttpUrlSchema(2048).nullable(),
    role: userRoleSchema,
    disabled: z.boolean(),
    created_at: z.iso.datetime({ offset: true }),
  })
  .strict();

export type AuthUserView = z.infer<typeof authUserSchema>;

export const oauthAccountSummarySchema = z
  .object({
    id: z.uuid(),
    provider: oauthProviderSchema,
    email: normalizedEmailSchema,
    created_at: z.iso.datetime({ offset: true }),
  })
  .strict();

export const authSessionInfoSchema = z
  .object({
    id: z.uuid(),
    audience: sessionAudienceSchema,
    expires_at: z.iso.datetime({ offset: true }),
    created_at: z.iso.datetime({ offset: true }),
  })
  .strict();

export const authSessionResponseSchema = z
  .object({
    user: authUserSchema,
    session: authSessionInfoSchema,
    has_password: z.boolean().optional(),
    oauth_accounts: z.array(oauthAccountSummarySchema).optional(),
  })
  .strict();

export type AuthSessionResponse = z.infer<typeof authSessionResponseSchema>;

export const updateProfilePasswordInputSchema = z
  .object({
    name: z.string().trim().min(1).max(120).optional(),
    current_password: z.string().min(1).max(128).optional(),
    new_password: z.string().min(8).max(128).optional(),
    revoke_other_sessions: z.boolean().default(false),
  })
  .strict()
  .superRefine((input, ctx) => {
    if (input.name === undefined && input.new_password === undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["name"],
        message: "Provide name or new_password to update",
      });
    }
  });

export type UpdateProfilePasswordInput = z.infer<typeof updateProfilePasswordInputSchema>;

export const sessionViewSchema = z
  .object({
    id: z.uuid(),
    audience: sessionAudienceSchema,
    ip: z.string().max(128).nullable(),
    user_agent: z.string().max(1024).nullable(),
    current: z.boolean(),
    expires_at: z.iso.datetime({ offset: true }),
    created_at: z.iso.datetime({ offset: true }),
  })
  .strict();

export type SessionView = z.infer<typeof sessionViewSchema>;
