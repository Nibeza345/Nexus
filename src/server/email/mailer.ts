import "server-only";

export interface EmailMessage {
  to: string;
  subject: string;
  /** Plain-text body. Always present; the HTML part is an enhancement. */
  text: string;
  html: string;
}

/**
 * Outbound email. Callers depend on this interface only, so the transport
 * (SMTP in development and production, in-memory in tests) is swappable.
 */
export interface Mailer {
  send(message: EmailMessage): Promise<void>;
}

/** Collects messages instead of sending them. For tests. */
export class MemoryMailer implements Mailer {
  readonly sent: EmailMessage[] = [];

  async send(message: EmailMessage): Promise<void> {
    this.sent.push(message);
  }

  /** Most recent message to an address, compared case-insensitively. */
  lastTo(address: string): EmailMessage | undefined {
    return this.sent.findLast(
      (message) => message.to.toLowerCase() === address.toLowerCase(),
    );
  }

  clear(): void {
    this.sent.length = 0;
  }
}
