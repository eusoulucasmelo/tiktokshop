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

async function listAllOffers(token) {
  const headers = {
    Authorization: `Bearer ${token}`,
    "Content-Type": "application/json"
  };

  let all = [];
  let url = `${API_BASE}/public_api/offers/?limit=100`;

  while (url) {
    const res = await fetch(url, { headers });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) break;
    const items = Array.isArray(json) ? json : (json.results || json.data || []);
    all = all.concat(items);
    url = json.next || null;
  }

  return all;
}

async function resolveOfferByAmount(token, targetPrice) {
  const offers = await listAllOffers(token);
  if (!offers.length) {
    return { ok: false, error: "Nenhuma oferta encontrada na conta Cakto." };
  }

  const activeOffers = offers.filter((o) => {
    const st = String(o.status || "").toLowerCase();
    return !st || st === "active" || st === "ativo";
  });
  const pool = activeOffers.length ? activeOffers : offers;

  if (targetPrice > 0) {
    const exact = pool.find((o) => Math.abs(Number(o.price || 0) - targetPrice) < 0.05);
    if (exact && exact.id) {
      return { ok: true, offerId: exact.id, matchedPrice: Number(exact.price), exact: true };
    }

    // Se nao houver valor exato cadastrado, escolhe a oferta ativa com preco mais proximo
    const sorted = [...pool].sort(
      (a, b) => Math.abs(Number(a.price || 0) - targetPrice) - Math.abs(Number(b.price || 0) - targetPrice)
    );
    return {
      ok: true,
      offerId: sorted[0].id,
      matchedPrice: Number(sorted[0].price),
      exact: false,
      availablePrices: pool.map((o) => ({ id: o.id, price: Number(o.price), name: o.name }))
    };
  }

  return { ok: true, offerId: pool[0].id, matchedPrice: Number(pool[0].price), exact: false };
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
    let matchInfo = null;

    if (!offerId) {
      const resolved = await resolveOfferByAmount(auth.token, amount);
      if (!resolved.ok) {
        return res.status(400).json({ ok: false, hasToken: true, error: resolved.error });
      }
      offerId = resolved.offerId;
      matchInfo = resolved;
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
        offerId,
        matchInfo,
        status: payRes.status,
        caktoError: payJson
      });
    }

    const pixCode = (payJson.pix && payJson.pix.qrCode) ? payJson.pix.qrCode : "";
    return res.status(200).json({
      ok: true,
      orderId: payJson.id,
      refId: payJson.refId,
      amount: payJson.amount,
      requestedAmount: amount,
      offerId,
      matchInfo,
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
