export interface Email {
  to: string;
  subject: string;
}

export interface Mailer {
  send(email: Email): Promise<void>;
}

/** Stand-in for a real email provider. */
export const logMailer: Mailer = {
  async send(email) {
    console.log(`[email] to=${email.to} subject=${JSON.stringify(email.subject)}`);
  },
};

/** Replay mode: nothing leaves the process. */
export function recordingMailer(): Mailer & { sent: Email[] } {
  const sent: Email[] = [];
  return { sent, send: async (email) => void sent.push(email) };
}
