/** A file sent with a message, such as a calendar file. `content` is the file's text, sent as UTF-8, or its bytes (a signed PDF). */
export type MailAttachment = { filename: string; contentType: string; content: string | Buffer };
/** An attachment's bytes, as both senders put them in the message. */
export const attachmentBytes = (a: MailAttachment): Buffer => (typeof a.content === "string" ? Buffer.from(a.content, "utf8") : a.content);
/** `replyTo`: the address an answer goes to in place of the portal's own mailbox (a club message's poster). No other mail sets it. */
export type MailMessage = { to: string; replyTo?: string; subject: string; text: string; html: string; attachments?: MailAttachment[] };
/** Sends one message; throws MailSendError. */
export type MailSender = (m: MailMessage) => Promise<void>;
/**
 * A send failure. The message is a fixed sentence plus the provider's error code: safe to show staff and to audit, never
 * the body. `recipientRefused`: the server took the connection and the sender but refused this one address on its own
 * account (SMTP: a reply to RCPT TO whose enhanced code is not about policy, the mail system or the network,
 * refusedThisRecipient() in ./refusal.ts; Graph: ErrorInvalidRecipients): the address's problem, not the mail's own, so
 * a batch of mail to other people goes on (sendOwedWelcomes(), src/lib/parents/welcome.ts).
 */
export class MailSendError extends Error {
  readonly recipientRefused: boolean;
  constructor(message: string, recipientRefused = false) { super(message); this.recipientRefused = recipientRefused; }
}
export type SmtpSecurity = "starttls" | "tls";
export type StoredMailConfig =
  | { method: "graph"; mailbox: string }
  | { method: "smtp"; host: string; port: number; security: SmtpSecurity; username: string; from: string; passwordCiphertext: string; passwordKeyId: string };
export type MailPurpose = "signin_code" | "welcome" | "email_change_confirm" | "email_change_notice" | "email_change_staff_confirm" | "email_change_staff_notice" | "test" | "volunteer_confirm" | "volunteer_notice" | "form_copy" | "form_reminder" | "volunteer_reminder" | "volunteer_waitlist" | "due_reminder" | "password_setup" | "password_reset" | "choose_password" | "password_changed" | "signin_reset" | "account_connected" | "accounts_disconnected" | "guardian_request_answered" | "registration_continue" | "registration_has_sign_in" | "registration_added" | "registration_declined" | "staff_setup" | "staff_password_reset" | "staff_signin_reset" | "certificate_expiring" | "club_message" | "club_message_update" | "calendar_event_cancelled" | "calendar_event_changed" | "absence_notice" | "absence_day_moved" | "template_test" | "store_order_sent" | "dues_payment_paid" | "shop_receipt" | "health_reader" | "health_deleted";
