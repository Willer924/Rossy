export type EmailVerificationPurpose = "register" | "reset_password";

export type RossyLocale = "zh" | "en";

export function normalizeLocale(raw?: unknown): RossyLocale {
  if (typeof raw === "string" && raw.trim().toLowerCase().startsWith("en")) {
    return "en";
  }
  return "zh";
}

export interface EmailVerificationPayload {
  to: string;
  code: string;
  purpose: EmailVerificationPurpose;
  expiresInMinutes: number;
  publicUrl?: string;
  locale?: RossyLocale;
}

export interface AdminAlertEmailPayload {
  to: string;
  subject: string;
  headline: string;
  bodyText: string;
  publicUrl?: string;
}

export interface EmailSendResult {
  ok: boolean;
  provider: "resend" | "custom";
  messageId?: string;
  error?: string;
}

export interface EmailSender {
  isConfigured(): boolean;
  sendVerificationCode(input: EmailVerificationPayload): Promise<EmailSendResult>;
  sendAdminAlert?(input: AdminAlertEmailPayload): Promise<EmailSendResult>;
}

export type TurnstileVerifier = (token: string, remoteIp?: string) => Promise<boolean>;

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export function buildVerificationEmailContent(input: EmailVerificationPayload): {
  subject: string;
  html: string;
  text: string;
} {
  const isReset = input.purpose === "reset_password";
  const locale = normalizeLocale(input.locale);
  const safeSite = escapeHtml((input.publicUrl || "https://getrossy.me").replace(/\/$/, ""));
  const safeCode = escapeHtml(input.code);

  if (locale === "en") {
    const actionTitle = isReset
      ? "Reset your Rossy password"
      : "Verify your email & open your Rossy workspace";
    const actionDesc = isReset
      ? "You requested a password reset for your Rossy account. Enter this 6-digit verification code to continue:"
      : "Welcome to Rossy! Enter this 6-digit verification code to verify your email address:";
    const subject = isReset
      ? `[Rossy] Password reset code: ${input.code}`
      : `[Rossy] Verification code: ${input.code}`;

    const html = `<!doctype html>
<html lang="en">
  <body style="margin:0;padding:24px;background:#f7f5f0;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#1a1816;">
    <div style="max-width:480px;margin:0 auto;background:#ffffff;border:1px solid #e7e2d9;border-radius:12px;padding:28px 28px 24px;">
      <div style="font-size:15px;font-weight:700;letter-spacing:-0.01em;color:#1a1816;margin-bottom:16px;">Rossy</div>
      <h1 style="margin:0 0 10px;font-size:19px;font-weight:600;color:#1a1816;">${escapeHtml(actionTitle)}</h1>
      <p style="margin:0 0 20px;font-size:14px;line-height:1.6;color:#57524b;">${escapeHtml(actionDesc)}</p>
      <div style="margin:0 0 20px;padding:16px 20px;background:#f7f5f0;border:1px dashed #d5cdc0;border-radius:10px;text-align:center;">
        <span style="font-family:'SFMono-Regular',Consolas,Menlo,monospace;font-size:30px;font-weight:700;letter-spacing:0.24em;color:#1a1816;">${safeCode}</span>
      </div>
      <p style="margin:0 0 16px;font-size:13px;line-height:1.6;color:#6e6860;">
        This code expires in <strong>${input.expiresInMinutes} minutes</strong> and can only be used once. If you didn't request this, you can safely ignore this email.
      </p>
      <div style="padding-top:14px;border-top:1px solid #eee9e1;font-size:12px;color:#8e877e;">
        Rossy · Multiplayer &amp; Personal Agent Workflow Canvas · <a href="${safeSite}" style="color:#6e6860;text-decoration:none;">${safeSite}</a>
      </div>
    </div>
  </body>
</html>`;

    const text = `${actionTitle}\n\n${actionDesc}\n\nVerification code: ${input.code}\n\nValid for ${input.expiresInMinutes} minutes (single use). If you didn't request this, you can safely ignore this email.\n${input.publicUrl || "https://getrossy.me"}`;

    return { subject, html, text };
  }

  const actionTitle = isReset ? "重置你的 Rossy 登录密码" : "验证你的邮箱并开启 Rossy 空间";
  const actionDesc = isReset
    ? "你正在申请重置 Rossy 账号密码，请在页面中输入以下 6 位验证码："
    : "欢迎使用 Rossy！请在注册页面中输入以下 6 位验证码完成邮箱验证：";
  const subject = isReset
    ? `【Rossy】重置密码验证码：${input.code}`
    : `【Rossy】注册验证码：${input.code}`;

  const html = `<!doctype html>
<html lang="zh-CN">
  <body style="margin:0;padding:24px;background:#f7f5f0;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,'PingFang SC','Microsoft YaHei',sans-serif;color:#1a1816;">
    <div style="max-width:480px;margin:0 auto;background:#ffffff;border:1px solid #e7e2d9;border-radius:12px;padding:28px 28px 24px;">
      <div style="font-size:15px;font-weight:700;letter-spacing:-0.01em;color:#1a1816;margin-bottom:16px;">Rossy</div>
      <h1 style="margin:0 0 10px;font-size:19px;font-weight:600;color:#1a1816;">${escapeHtml(actionTitle)}</h1>
      <p style="margin:0 0 20px;font-size:14px;line-height:1.6;color:#57524b;">${escapeHtml(actionDesc)}</p>
      <div style="margin:0 0 20px;padding:16px 20px;background:#f7f5f0;border:1px dashed #d5cdc0;border-radius:10px;text-align:center;">
        <span style="font-family:'SFMono-Regular',Consolas,Menlo,monospace;font-size:30px;font-weight:700;letter-spacing:0.24em;color:#1a1816;">${safeCode}</span>
      </div>
      <p style="margin:0 0 16px;font-size:13px;line-height:1.6;color:#6e6860;">
        验证码 <strong>${input.expiresInMinutes} 分钟</strong>内有效，仅可使用一次。如果这不是你本人操作，请直接忽略此邮件。
      </p>
      <div style="padding-top:14px;border-top:1px solid #eee9e1;font-size:12px;color:#8e877e;">
        Rossy · 多人与个人 Agent 协同工作流画布 · <a href="${safeSite}" style="color:#6e6860;text-decoration:none;">${safeSite}</a>
      </div>
    </div>
  </body>
</html>`;

  const text = `${actionTitle}\n\n${actionDesc}\n\n验证码：${input.code}\n\n有效期：${input.expiresInMinutes} 分钟（仅可使用一次）。如非本人操作请忽略。\n${input.publicUrl || "https://getrossy.me"}`;

  return { subject, html, text };
}

export function buildAdminAlertEmailContent(input: AdminAlertEmailPayload): {
  subject: string;
  html: string;
  text: string;
} {
  const safeSite = escapeHtml((input.publicUrl || "https://getrossy.me").replace(/\/$/, ""));
  const safeHeadline = escapeHtml(input.headline);
  const safeBodyHtml = escapeHtml(input.bodyText).replace(/\n/g, "<br/>");
  const html = `<!doctype html>
<html lang="zh-CN">
  <body style="margin:0;padding:24px;background:#f7f5f0;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,'PingFang SC',sans-serif;color:#1a1816;">
    <div style="max-width:520px;margin:0 auto;background:#ffffff;border:1px solid #e7e2d9;border-radius:12px;padding:26px;">
      <div style="font-size:14px;font-weight:700;color:#b45309;margin-bottom:10px;">Rossy Admin Quota Guard</div>
      <h1 style="margin:0 0 12px;font-size:18px;font-weight:600;color:#1a1816;">${safeHeadline}</h1>
      <div style="margin:0 0 18px;padding:14px 16px;background:#faf8f4;border:1px solid #e7e2d9;border-radius:8px;font-size:13px;line-height:1.65;color:#3f3a34;">
        ${safeBodyHtml}
      </div>
      <div style="padding-top:12px;border-top:1px solid #eee9e1;font-size:12px;color:#8e877e;">
        Rossy Operations Monitor · <a href="${safeSite}/?admin=metrics" style="color:#6e6860;text-decoration:none;">${safeSite}/?admin=metrics</a>
      </div>
    </div>
  </body>
</html>`;
  const text = `${input.headline}\n\n${input.bodyText}\n\nDashboard: ${(input.publicUrl || "https://getrossy.me").replace(/\/$/, "")}/?admin=metrics`;
  return { subject: input.subject, html, text };
}

export class ResendEmailSender implements EmailSender {
  private readonly apiKey: string;
  private readonly from: string;
  private readonly apiBaseUrl: string;

  constructor(options?: { apiKey?: string; from?: string; apiBaseUrl?: string }) {
    this.apiKey = (options?.apiKey ?? process.env.ROSSY_RESEND_API_KEY ?? "").trim();
    this.from = (
      options?.from ??
      process.env.ROSSY_EMAIL_FROM ??
      "Rossy <noreply@getrossy.me>"
    ).trim();
    this.apiBaseUrl = (options?.apiBaseUrl ?? "https://api.resend.com").replace(/\/$/, "");
  }

  isConfigured(): boolean {
    return Boolean(this.apiKey && this.from);
  }

  async sendVerificationCode(input: EmailVerificationPayload): Promise<EmailSendResult> {
    if (!this.isConfigured()) {
      return {
        ok: false,
        provider: "resend",
        error: "未配置 ROSSY_RESEND_API_KEY",
      };
    }
    const { subject, html, text } = buildVerificationEmailContent(input);
    try {
      const res = await fetch(`${this.apiBaseUrl}/emails`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${this.apiKey}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          from: this.from,
          to: [input.to],
          subject,
          html,
          text,
        }),
        signal: AbortSignal.timeout(10_000),
      });
      const data = (await res.json().catch(() => ({}))) as {
        id?: string;
        message?: string;
        name?: string;
      };
      if (!res.ok) {
        return {
          ok: false,
          provider: "resend",
          error: data.message || `Resend HTTP ${res.status}`,
        };
      }
      return {
        ok: true,
        provider: "resend",
        ...(data.id ? { messageId: data.id } : {}),
      };
    } catch (err) {
      return {
        ok: false,
        provider: "resend",
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  async sendAdminAlert(input: AdminAlertEmailPayload): Promise<EmailSendResult> {
    if (!this.isConfigured()) {
      return {
        ok: false,
        provider: "resend",
        error: "未配置 ROSSY_RESEND_API_KEY",
      };
    }
    const { subject, html, text } = buildAdminAlertEmailContent(input);
    try {
      const res = await fetch(`${this.apiBaseUrl}/emails`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${this.apiKey}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          from: this.from,
          to: [input.to],
          subject,
          html,
          text,
        }),
        signal: AbortSignal.timeout(10_000),
      });
      const data = (await res.json().catch(() => ({}))) as {
        id?: string;
        message?: string;
      };
      if (!res.ok) {
        return {
          ok: false,
          provider: "resend",
          error: data.message || `Resend HTTP ${res.status}`,
        };
      }
      return {
        ok: true,
        provider: "resend",
        ...(data.id ? { messageId: data.id } : {}),
      };
    } catch (err) {
      return {
        ok: false,
        provider: "resend",
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }
}

export function createTurnstileVerifier(secretKey?: string): TurnstileVerifier {
  const secret = (secretKey ?? process.env.ROSSY_TURNSTILE_SECRET_KEY ?? "").trim();
  return async (token: string, remoteIp?: string): Promise<boolean> => {
    if (!secret) return true;
    const cleanToken = token.trim();
    if (!cleanToken) return false;
    try {
      const body = new URLSearchParams({
        secret,
        response: cleanToken,
      });
      if (remoteIp && remoteIp !== "local" && remoteIp !== "127.0.0.1" && remoteIp !== "::1") {
        body.set("remoteip", remoteIp);
      }
      const res = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body,
        signal: AbortSignal.timeout(8_000),
      });
      if (!res.ok) return false;
      const data = (await res.json().catch(() => ({}))) as { success?: boolean };
      return data.success === true;
    } catch {
      return false;
    }
  };
}
