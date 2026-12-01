import crypto from "crypto";

const API_BASE = "https://api.cakto.com.br";
let cachedToken = null;
let cachedTokenExpiresAt = 0;

async function getAccessToken() {
  if (cachedToken && Date.now() < cachedTokenExpiresAt) {
    return { ok: true, token: cachedToken };
  }

  const clientId = (process.env.CAKTO_CLIENT_ID || "").trim();
  const clientSecret = (process.env.CAKTO_CLIENT_SECRET || "").trim();

  if (!clientId || !clientSecret) {
    return { ok: false, error: "CAKTO_CLIENT_ID ou CAKTO_CLIENT_SECRET ausentes na Vercel" };
  }

  const params = new URLSearchParams();
  params.append("client_id", clientId);
  params.append("client_secret", clientSecret);

  const res = await fetch(`${API_BASE}/public_api/token/`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: params.toString()
  });

  const json = await res.json().catch(() => ({}));
  if (!res.ok || !json.access_token) {
    return { ok: false, status: res.status, error: json };
  }

  cachedToken = json.access_token;
  const expiresInSec = Number(json.expires_in || 36000);
  cachedTokenExpiresAt = Date.now() + Math.max(60, expiresInSec - 300) * 1000;

  return { ok: true, token: cachedToken, scope: json.scope || "" };
}

async function resolveOfferId(token, targetPrice) {
  const headers = {
    Authorization: `Bearer ${token}`,
    "Content-Type": "application/json"
  };

  const offersRes = await fetch(`${API_BASE}/public_api/offers/`, { headers });
  const offersJson = await offersRes.json().catch(() => ({}));
  const list = Array.isArray(offersJson) ? offersJson : (offersJson.results || []);
  const offer = list[0];
  if (!offer || !offer.id) return { ok: false, step: "list_offers", status: offersRes.status, detail: offersJson };

  if (targetPrice > 0 && Number(offer.price) !== Number(targetPrice)) {
    const patchRes = await fetch(`${API_BASE}/public_api/offers/${offer.id}/`, {
      method: "PATCH",
      headers,
      body: JSON.stringify({ price: Number(targetPrice.toFixed(2)) })
    });
    if (!patchRes.ok) {
      const patchErr = await patchRes.json().catch(() => ({}));
      return { ok: false, step: "patch_offer", status: patchRes.status, detail: patchErr, offerId: offer.id };
    }
  }

  return { ok: true, offerId: offer.id };
}

export default async function handler(req, res) {
  if (req.method !== "POST") {
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }

  try {
    const body = typeof req.body === "string" ? JSON.parse(req.body) : (req.body || {});
    const amount = Number(body.amount || 0);
    const customer = body.customer || {};

    const auth = await getAccessToken();
    if (!auth.ok) {
      return res.status(401).json({ ok: false, hasToken: false, tokenError: auth.error });
    }

    let offerId = body.offerId || null;
    if (!offerId) {
      const resolved = await resolveOfferId(auth.token, amount);
      if (!resolved.ok) {
        return res.status(400).json({
          ok: false,
          hasToken: true,
          scope: auth.scope,
          offerError: resolved
        });
      }
      offerId = resolved.offerId;
    }

    const cleanDoc = String(customer.docNumber || customer.cpf || "12345678909").replace(/\D/g, "");
    const cleanPhone = String(customer.phone || "5534999999999").replace(/\D/g, "");
    const fullPhone = cleanPhone.startsWith("55") ? cleanPhone : `55${cleanPhone}`;

    const payload = {
      paymentMethod: "pix",
      customer: {
        name: customer.name || "Cliente Loja",
        email: customer.email || "cliente@economizebrasil.com",
        phone: fullPhone,
        fingerprint: `fp_${crypto.randomUUID()}`,
        docType: cleanDoc.length > 11 ? "cnpj" : "cpf",
        docNumber: cleanDoc
      },
      items: [{ offerId, quantity: 1, offerType: "main" }]
    };

    const payRes = await fetch(`${API_BASE}/public_api/payments/`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${auth.token}`,
        "Content-Type": "application/json",
        "X-Idempotency-Key": crypto.randomUUID()
      },
      body: JSON.stringify(payload)
    });

    const payJson = await payRes.json().catch(() => ({}));
    if (!payRes.ok) {
      return res.status(payRes.status).json({
        ok: false,
        hasToken: true,
        scope: auth.scope,
        status: payRes.status,
        caktoError: payJson
      });
    }

    const pixCode = payJson.pix && payJson.pix.qrCode ? payJson.pix.qrCode : "";
    return res.status(200).json({
      ok: true,
      orderId: payJson.id,
      refId: payJson.refId,
      amount: payJson.amount,
      pixCode,
      expirationDate: payJson.pix ? payJson.pix.expirationDate : null
    });
  } catch (err) {
    return res.status(500).json({
      ok: false,
      error: err && err.message ? err.message : "Erro interno ao gerar PIX"
    });
  }
}
