export type AppLocale = "zh" | "en";
export type RossyLocale = AppLocale;

export const LOCALE_STORAGE_KEY = "rossy_locale_v1";

let currentLocaleSnapshot: AppLocale = "zh";

export function normalizeLocale(raw: string | null | undefined): AppLocale | null {
  const s = (raw ?? "").trim().toLowerCase();
  if (!s) return null;
  if (s === "en" || s.startsWith("en-")) return "en";
  if (s === "zh" || s.startsWith("zh-")) return "zh";
  return null;
}

export function setCurrentLocaleSnapshot(locale: AppLocale): void {
  currentLocaleSnapshot = locale;
}

export function getCurrentLocale(): AppLocale {
  return currentLocaleSnapshot;
}

export function detectInitialLocale(): AppLocale {
  if (typeof window === "undefined") return "zh";
  try {
    const url = new URL(window.location.href);
    const queryLang = normalizeLocale(url.searchParams.get("lang"));
    if (queryLang) {
      localStorage.setItem(LOCALE_STORAGE_KEY, queryLang);
      url.searchParams.delete("lang");
      window.history.replaceState(window.history.state, "", url.toString());
      currentLocaleSnapshot = queryLang;
      return queryLang;
    }
  } catch {
    // ignore malformed URL
  }
  try {
    const saved = normalizeLocale(localStorage.getItem(LOCALE_STORAGE_KEY));
    if (saved) {
      currentLocaleSnapshot = saved;
      return saved;
    }
  } catch {
    // ignore storage errors
  }
  try {
    const langs =
      Array.isArray(navigator.languages) && navigator.languages.length > 0
        ? navigator.languages
        : [navigator.language];
    for (const lang of langs) {
      if (!lang) continue;
      if (lang.toLowerCase().startsWith("zh")) {
        currentLocaleSnapshot = "zh";
        return "zh";
      }
      if (lang.toLowerCase().startsWith("en")) {
        currentLocaleSnapshot = "en";
        return "en";
      }
    }
    const primary = (langs[0] ?? "").toLowerCase();
    const detected: AppLocale = primary && !primary.startsWith("zh") ? "en" : "zh";
    currentLocaleSnapshot = detected;
    return detected;
  } catch {
    currentLocaleSnapshot = "zh";
    return "zh";
  }
}

export function isStarterProjectName(name: string | null | undefined): boolean {
  const clean = (name ?? "").trim();
  return clean === "快速上手项目" || clean === "Quickstart Project";
}

const SERVER_ERROR_MAP: Array<[RegExp, string]> = [
  [/邮箱或密码错误/i, "Incorrect email or password."],
  [/该邮箱已注册/i, "This email is already registered. Please sign in instead."],
  [/验证码.*(?:无效|错误|不匹配)/i, "Invalid verification code. Please check and try again."],
  [/验证码.*过期/i, "Verification code has expired. Please request a new one."],
  [/发送过于频繁|冷却|稍后再试/i, "Too many requests. Please wait a moment and try again."],
  [/请输入有效.*邮箱/i, "Please enter a valid email address."],
  [/密码.*(?:至少|不能少于)\s*6/i, "Password must be at least 6 characters."],
  [/邀请码.*(?:无效|不存在|过期|上限)/i, "This invite code is invalid or expired."],
  [/安全校验未通过|防刷/i, "Security check failed. Please retry."],
  [/当前服务器未开放公开注册/i, "Public signups are disabled on this server."],
  [/工作空间名额已满|注册人数已达上限/i, "Workspace capacity has been reached on this server."],
  [/至少保留一个活跃项目/i, "Keep at least one active project in the workspace."],
  [/登录会话已失效|未登录|请先登录/i, "Your session has expired. Please sign in again."],
  [/未配置.*GitHub/i, "GitHub OAuth is not configured on this server."],
];

export function translateServerMessage(
  msg: string,
  locale: AppLocale = currentLocaleSnapshot,
): string {
  if (locale !== "en" || !msg) return msg;
  for (const [pattern, replacement] of SERVER_ERROR_MAP) {
    if (pattern.test(msg)) return replacement;
  }
  return msg;
}

export function translateStatusReason(
  reason: string,
  locale: AppLocale = currentLocaleSnapshot,
): string {
  if (locale !== "en" || !reason) return reason;
  if (reason === "暂无进行中的请求") return "No open requests";
  if (reason === "已完成") return "Completed";
  if (reason === "推进中") return "In progress";
  if (reason === "关联分支活跃") return "Active branch";
  if (reason === "近期有进度更新") return "Recent progress update";
  if (reason === "待认领") return "Awaiting claim";
  if (reason === "待确认负责人") return "Owner confirmation needed";
  let m: RegExpMatchArray | null;
  if ((m = reason.match(/^等待前置：(.+)$/))) return `Waiting on: ${m[1]!.replace(/、/g, ", ")}`;
  if ((m = reason.match(/^阻塞：(.+)$/))) return `Blocked: ${m[1]}`;
  if ((m = reason.match(/^人工纠正状态：(.+)$/))) return `Manual override: ${m[1]}`;
  if ((m = reason.match(/^分支 (.+) 测试未通过$/))) return `Branch ${m[1]} tests failing`;
  if ((m = reason.match(/^PR #(\d+) CI 未通过(?:（(.+)）)?$/))) {
    return m[2] ? `PR #${m[1]} CI failing (${m[2].replace(/、/g, ", ")})` : `PR #${m[1]} CI failing`;
  }
  if ((m = reason.match(/^PR #(\d+) 存在合并冲突$/))) return `PR #${m[1]} has merge conflicts`;
  if ((m = reason.match(/^PR #(\d+) 已合并$/))) return `PR #${m[1]} merged`;
  if ((m = reason.match(/^关联 PR #(\d+)(?:（(待修改|已通过)）)?$/))) {
    const tag = m[2] === "待修改" ? " (changes requested)" : m[2] === "已通过" ? " (approved)" : "";
    return `Linked PR #${m[1]}${tag}`;
  }
  if ((m = reason.match(/^子项受阻：(.+)$/))) return `Subtask blocked: ${m[1]!.replace(/、/g, ", ")}`;
  if ((m = reason.match(/^(\d+) 项分工待确认$/))) return `${m[1]} ownership checks pending`;
  if ((m = reason.match(/^(\d+) 份回复草稿待确认$/))) return `${m[1]} reply draft(s) awaiting approval`;
  if ((m = reason.match(/^(\d+) 条阻塞请求处理中$/))) return `${m[1]} blocking request(s) open`;
  if ((m = reason.match(/^(\d+) 条请求处理中$/))) return `${m[1]} open request(s)`;
  if ((m = reason.match(/^(\d+) 条请求待认领$/))) return `${m[1]} request(s) awaiting claim`;
  return reason;
}
