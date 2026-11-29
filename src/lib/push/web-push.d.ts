// The part of the web-push package (an exact version in package.json) the portal uses: making its VAPID key pair and
// sending one push (src/lib/push/keys.ts, sender.ts). The package ships no types of its own.
declare module "web-push" {
  export type PushSubscription = { endpoint: string; keys: { p256dh: string; auth: string } };
  export type RequestOptions = {
    vapidDetails?: { subject: string; publicKey: string; privateKey: string };
    TTL?: number; urgency?: "very-low" | "low" | "normal" | "high"; topic?: string; timeout?: number;
  };
  export type SendResult = { statusCode: number; body: string; headers: Record<string, string> };
  export function generateVAPIDKeys(): { publicKey: string; privateKey: string };
  export function sendNotification(subscription: PushSubscription, payload?: string | Buffer | null, options?: RequestOptions): Promise<SendResult>;
  const webpush: { generateVAPIDKeys: typeof generateVAPIDKeys; sendNotification: typeof sendNotification };
  export default webpush;
}
