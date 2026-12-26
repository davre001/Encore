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

export function formatAuthError(err: unknown, fallbackStatus = 500): string {
  if (isCanceledAuthError(err)) {
    return USER_CANCELED_MESSAGE;
  }
  const status = extractHttpStatus(err);
  if (status !== null) {
    return formatHttpStatusError(status);
  }
  if (err instanceof TypeError) {
    return formatHttpStatusError(503);
  }
  return formatHttpStatusError(fallbackStatus);
}
