// Payment providers. Midtrans Snap when MIDTRANS_SERVER_KEY is set, otherwise a local "mock"
// provider for development (disabled when NODE_ENV=production).
// Docs: https://docs.midtrans.com/docs/snap-snap-integration-guide , https://docs.midtrans.com/reference/handle-notifications
import { createHash, timingSafeEqual } from "node:crypto";
import { config } from "./config.mjs";

const snapBase = () => config.midtrans.production ? "https://app.midtrans.com" : "https://app.sandbox.midtrans.com";
const authHeader = () => "Basic " + Buffer.from(config.midtrans.serverKey + ":").toString("base64");

export const providerName = () => (config.midtrans.serverKey ? "midtrans" : config.allowMockPayments ? "mock" : "none");

// Returns { redirectUrl, ref }
export async function createPayment(order, song, { fetchImpl = fetch } = {}) {
  const provider = providerName();
  if (provider === "mock") return { redirectUrl: `/pay/mock/${order.id}`, ref: null };
  if (provider === "none") throw new Error("No payment provider configured");
  const res = await fetchImpl(`${snapBase()}/snap/v1/transactions`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json", Authorization: authHeader() },
    body: JSON.stringify({
      transaction_details: { order_id: order.id, gross_amount: order.amount_idr },
      item_details: [{ id: song.id, price: order.amount_idr, quantity: 1, name: `Licence: ${song.title}`.slice(0, 50) }],
      customer_details: { first_name: order.buyer_name.slice(0, 50), email: order.buyer_email },
      callbacks: { finish: `${config.baseUrl}/order/${order.id}` },
    }),
    signal: AbortSignal.timeout(15_000),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok || !body.redirect_url) throw new Error(`Midtrans ${res.status}: ${JSON.stringify(body).slice(0, 200)}`);
  return { redirectUrl: body.redirect_url, ref: body.token };
}

// signature_key = SHA512(order_id + status_code + gross_amount + ServerKey)
export function midtransSignatureOk(n) {
  if (!config.midtrans.serverKey || typeof n?.signature_key !== "string") return false;
  const expected = createHash("sha512").update(`${n.order_id}${n.status_code}${n.gross_amount}${config.midtrans.serverKey}`).digest("hex");
  const a = Buffer.from(expected), b = Buffer.from(n.signature_key);
  return a.length === b.length && timingSafeEqual(a, b);
}

// Maps a Midtrans notification to our order status.
export function midtransStatus(n) {
  const s = n.transaction_status;
  if (s === "settlement" || (s === "capture" && n.fraud_status === "accept")) return "paid";
  if (s === "expire") return "expired";
  if (["deny", "cancel", "failure"].includes(s)) return "failed";
  return "pending";
}
