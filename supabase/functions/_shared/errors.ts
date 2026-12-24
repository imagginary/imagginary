/** An error whose message is safe and useful to show to the user. */
export class CloudError extends Error {
  readonly code: string;
  readonly status: number;
  constructor(code: string, message: string, status = 400) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

/**
 * A provider said no. Trouble with our own account there (key, plan, balance, limits) is written to
 * the log for us. The customer must not read "top up" or "upgrade": it is not about their account.
 */
export function refused(service: string, status: number, details = ''): CloudError {
  if ([401, 402, 403, 429].includes(status) || /\b(balance|billing|subscription|quota|top up|api key)\b/i.test(details)) {
    console.error(`[provider account] ${service} ${status}: ${details}`);
    return new CloudError('provider', `${service} is not available right now. This is on our side, not a problem with your account or your credits. Please try again later.`, 503);
  }
  return new CloudError('provider', `${service} refused the request (${status})${details ? `: ${details}` : ''}`, 502);
}
