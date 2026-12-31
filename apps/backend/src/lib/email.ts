import nodemailer from "nodemailer";
import type { Transporter } from "nodemailer";
import { env } from "../config/env";
import { logger } from "../config/logger";
import { whyNotEmail } from "./email-guard";
import { renderEmail, type EmailContent } from "./email-template";

/**
 * Email service using Nodemailer with Zoho SMTP
 *
 * Handles:
 * - Email verification
 * - Password reset
 * - Account notifications
 */

let transporter: Transporter | null = null;

/**
 * Initialize email transporter with Zoho SMTP configuration
 */
function getTransporter(): Transporter {
  if (!transporter) {
    transporter = nodemailer.createTransport({
      host: env.SMTP_HOST,
      port: env.SMTP_PORT,
      secure: env.SMTP_SECURE, // true for 465, false for other ports
      auth: {
        user: env.SMTP_USER,
        pass: env.SMTP_PASSWORD,
      },
      // Additional Zoho-specific settings
      tls: {
        rejectUnauthorized: true,
      },
    });

    logger.info("Email transporter initialized with Zoho SMTP");
  }

  return transporter;
}

/**
 * Verify email transporter connection
 * @returns Promise resolving to true if connection is successful
 */
export async function verifyEmailConnection(): Promise<boolean> {
  try {
    const transport = getTransporter();
    await transport.verify();
    logger.info("Email connection verified successfully");
    return true;
  } catch (error) {
    logger.error({ error }, "Failed to verify email connection");
    return false;
  }
}

export interface EmailOptions {
  to: string;
  subject: string;
  html: string;
  text?: string;
}

/**
 * Send an email
 * @param options - Email options (to, subject, html, text)
 * @returns Promise resolving to true if email was sent successfully
 */
export async function sendEmail(options: EmailOptions): Promise<boolean> {
  try {
    const refused = await whyNotEmail(options.to);
    if (refused) {
      logger[refused === "too many in total" ? "error" : "warn"](
        { to: options.to, subject: options.subject, reason: refused },
        "Email not sent",
      );
      return false;
    }

    const transport = getTransporter();

    const info = await transport.sendMail({
      from: `"${env.SMTP_FROM_NAME}" <${env.SMTP_FROM_EMAIL}>`,
      to: options.to,
      subject: options.subject,
      html: options.html,
      text: options.text,
    });

    logger.info(
      { messageId: info.messageId, to: options.to },
      "Email sent successfully",
    );
    return true;
  } catch (error) {
    logger.error({ error, to: options.to }, "Failed to send email");
    return false;
  }
}

/** Every email of ours: the shared design, with a plain text copy. */
const sendDesigned = (to: string, subject: string, content: EmailContent) =>
  sendEmail({ to, subject, ...renderEmail(content) });

const hello = (name?: string) => (name?.trim() ? `Hi ${name.trim()},` : "Hi,");

/** Asks a new member to confirm their address. */
export function sendVerificationEmail(
  email: string,
  token: string,
  userName?: string,
): Promise<boolean> {
  return sendDesigned(email, "Confirm your email for Delta", {
    title: "Confirm your email",
    preview: "One tap, and your account is ready.",
    greeting: hello(userName),
    paragraphs: ["Welcome to Delta. Confirm that this is your email address to finish your account."],
    action: { label: "Confirm email", url: `${env.BETTER_AUTH_URL}/auth/verify-email?token=${token}` },
    notes: [
      "The link works for 24 hours.",
      "Did you not sign up for Delta? Ignore this email.",
    ],
  });
}

export function sendPasswordResetEmail(
  email: string,
  token: string,
  userName?: string,
): Promise<boolean> {
  return sendDesigned(email, "Choose a new Delta password", {
    title: "Choose a new password",
    preview: "The link works for 1 hour.",
    greeting: hello(userName),
    paragraphs: ["Someone asked for a new password for your Delta account. If that was you, choose one here."],
    action: { label: "Choose a password", url: `${env.BETTER_AUTH_URL}/auth/reset-password?token=${token}` },
    notes: [
      "The link works for 1 hour.",
      "Was this not you? Ignore this email. Your password stays the same.",
    ],
  });
}

/** After someone confirmed their address. */
export function sendWelcomeEmail(email: string, userName: string): Promise<boolean> {
  return sendDesigned(email, "Welcome to Delta", {
    title: "You're in",
    preview: "Three things to do first in the app.",
    greeting: hello(userName),
    paragraphs: ["Your email is confirmed. Open Delta on your phone and start with these:"],
    steps: [
      { title: "Add your photos", text: "We check each one before other people see it." },
      { title: "Verify your profile", text: "A short video shows you are real, and gives you more likes and messages." },
      { title: "Say who you want to meet", text: "Your preferences decide who you see." },
    ],
  });
}

/** Asks someone to prove that their new address is theirs. */
export function sendEmailChangeEmail(email: string, token: string): Promise<boolean> {
  return sendDesigned(email, "Confirm your new email for Delta", {
    title: "Confirm your new email",
    preview: "One tap, and your Delta account uses this address.",
    paragraphs: ["You asked to use this address for your Delta account. Confirm that it is yours."],
    action: { label: "Confirm email", url: `${env.BETTER_AUTH_URL}/auth/verify-email?token=${token}` },
    notes: [
      "The link works for 24 hours.",
      "Was this not you? Ignore this email and nothing changes.",
    ],
  });
}

/** Tells the old address, in case someone else made the change. */
export function sendEmailChangedEmail(oldEmail: string): Promise<boolean> {
  return sendDesigned(oldEmail, "Your Delta email address was changed", {
    title: "Your email address was changed",
    preview: "If this was not you, tell us right away.",
    paragraphs: [
      "Your Delta account now uses another email address, so you can't sign in with this one any more.",
      "Was this not you? Reply to this email right away, so we can help you get your account back.",
    ],
  });
}

/** What the team writes to a member. */
export function sendTeamEmail(email: string, subject: string, message: string): Promise<boolean> {
  return sendDesigned(email, `${subject} - Delta`, {
    title: subject,
    preview: "A message from the Delta team.",
    paragraphs: [message, "The Delta team"],
  });
}
