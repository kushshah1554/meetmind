import { createTransport } from 'nodemailer';

export function mailer(url: string, from: string) {
  const transport = createTransport({ url, connectionTimeout: 10_000, socketTimeout: 10_000 });
  return (mail: { to: string; subject: string; text: string }) =>
    transport.sendMail({ from, ...mail });
}

export type Mailer = ReturnType<typeof mailer>;
