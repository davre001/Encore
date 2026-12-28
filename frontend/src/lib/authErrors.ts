export const USER_CANCELED_MESSAGE = "Operation canceled by user";

export const HTTP_STATUS_TEXT: Record<number, string> = {
  400: "Bad Request",
  401: "Unauthorized",
  403: "Forbidden",
  404: "Not Found",
  408: "Request Timeout",
  409: "Conflict",
  422: "Unprocessable Entity",
  429: "Too Many Requests",
  500: "Internal Server Error",
  501: "Not Implemented",
  502: "Bad Gateway",
  503: "Service Unavailable",
  504: "Gateway Timeout",
};

export function formatHttpStatusError(status: number): string {
  const reason = HTTP_STATUS_TEXT[status];
  return reason ? `HTTP ${status} (${reason})` : `HTTP ${status}`;
}

export function createCanceledError(): Error & { canceled: true } {
  return Object.assign(new Error(USER_CANCELED_MESSAGE), { canceled: true as const });
}

export function createHttpError(status: number): Error & { status: number } {
  return Object.assign(new Error(formatHttpStatusError(status)), { status });
}

export function isCanceledAuthError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const candidate = err as { canceled?: unknown; cancelled?: unknown; name?: unknown };
  return (
    candidate.canceled === true ||
    candidate.cancelled === true ||
    candidate.name === "AbortError" ||
    candidate.name === "NotAllowedError"
  );
}

export function extractHttpStatus(err: unknown): number | null {
  if (err && typeof err === "object") {
    const status = (err as { status?: unknown }).status;
    if (typeof status === "number" && Number.isInteger(status) && status >= 100 && status <= 599) {
      return status;
    }
  }
  const message = err instanceof Error ? err.message : typeof err === "string" ? err : "";
  const match = message.match(/\b([45]\d{2})\b/);
  if (match) {
    return Number(match[1]);
  }
  return null;
}

function extractApiDetail(err: unknown): string {
  const message = err instanceof Error ? err.message : typeof err === "string" ? err : "";
  const match = message.match(/^API Error \d{3}[^:]*:\s*([\s\S]+)$/);
  return match?.[1]?.trim() ?? "";
}

export function formatAuthError(err: unknown, fallbackStatus = 500): string {
  if (isCanceledAuthError(err)) {
    return USER_CANCELED_MESSAGE;
  }
  const status = extractHttpStatus(err);
  const detail = extractApiDetail(err);
  const lower = detail.toLowerCase();

  if (status === 429) {
    return "Too many requests right now. Please wait a few seconds and try again.";
  }
  if (status === 403) {
    if (lower.includes("suspended")) {
      return detail;
    }
    return "Access denied. Please check your account and try again.";
  }
  if (status === 502 || status === 503) {
    if (
      lower.includes("testing mode") ||
      lower.includes("verify a domain") ||
      lower.includes("brevo_api_key")
    ) {
      return "Email delivery is restricted to the owner account in production right now. Please contact the admin to finish email setup.";
    }
    if (lower.includes("email") || lower.includes("verification")) {
      return "We couldn't send the verification email right now. Please try again in a moment.";
    }
    return "Service is temporarily unavailable. Please try again in a moment.";
  }
  if (status !== null) {
    return formatHttpStatusError(status);
  }
  if (err instanceof TypeError) {
    return "Service is temporarily unavailable. Please try again in a moment.";
  }
  return formatHttpStatusError(fallbackStatus);
}
