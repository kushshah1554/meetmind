import { createTransport } from 'nodemailer';

// shortcut: a fixed local sender, make it configurable before pointing SMTP_URL at a real server.
const FROM = 'MeetMind <no-reply@meetmind.local>';

export function mailer(url: string) {
  const transport = createTransport({ url, connectionTimeout: 10_000, socketTimeout: 10_000 });
  return (mail: { to: string; subject: string; text: string }) =>
    transport.sendMail({ from: FROM, ...mail });
}

export type Mailer = ReturnType<typeof mailer>;
