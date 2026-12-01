import crypto from "crypto";

const API_BASE = "https://api.cakto.com.br";
const CAKTO_FEE = 0.99;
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

async function resolveSingleOffer(token, targetSiteAmount) {
  const offers = await listAllOffers(token);
  if (!offers.length) {
    return { ok: false, error: "Nenhuma oferta encontrada na conta Cakto." };
  }

  const activeOffers = offers.filter((o) => {
    const st = String(o.status || "").toLowerCase();
    return !st || st === "active" || st === "ativo";
  });
  const pool = activeOffers.length ? activeOffers : offers;
  const targetCents = Math.round(targetSiteAmount * 100);

  // 1) Oferta unica onde (caktoPrice + 0,99) ou caktoPrice bate com o valor do site
  for (const o of pool) {
    const rawPrice = Number(o.price || 0);
    const siteWithFeeCents = Math.round((rawPrice + CAKTO_FEE) * 100);
    const rawCents = Math.round(rawPrice * 100);

    if (Math.abs(siteWithFeeCents - targetCents) <= 2 || Math.abs(rawCents - targetCents) <= 2) {
      return {
        ok: true,
        item: { offerId: o.id, quantity: 1, offerType: "main" },
        offerName: o.name,
        caktoPrice: rawPrice,
        sitePrice: Math.abs(siteWithFeeCents - targetCents) <= 2 ? siteWithFeeCents / 100 : rawCents / 100
      };
    }
  }

  // 2) Multiplos inteiros de uma oferta unica (ex: 2x ou 3x)
  for (const o of pool) {
    const rawPrice = Number(o.price || 0);
    const siteWithFeeCents = Math.round((rawPrice + CAKTO_FEE) * 100);
    if (siteWithFeeCents > 0 && targetCents > siteWithFeeCents) {
      const mult = Math.round(targetCents / siteWithFeeCents);
      if (mult >= 2 && Math.abs(siteWithFeeCents * mult - targetCents) <= 2) {
        return {
          ok: true,
          item: { offerId: o.id, quantity: mult, offerType: "main" },
          offerName: o.name,
          caktoPrice: rawPrice,
          sitePrice: (siteWithFeeCents * mult) / 100
        };
      }
    }
  }

  const neededCaktoPrice = Number(Math.max(0, targetSiteAmount - CAKTO_FEE).toFixed(2));
  return {
    ok: false,
    error: `A Cakto aceita apenas 1 oferta por cobranca. Cadastre uma oferta de R$ ${neededCaktoPrice.toFixed(2)} (equivale a R$ ${targetSiteAmount.toFixed(2)} com taxa de R$ ${CAKTO_FEE.toFixed(2)}).`,
    requestedSiteAmount: targetSiteAmount,
    neededCaktoPriceToCreate: neededCaktoPrice,
    availableOffers: pool.map((o) => ({
      id: o.id,
      name: o.name,
      caktoPrice: Number(o.price),
      sitePriceWithFee: Number((Number(o.price) + CAKTO_FEE).toFixed(2))
    }))
  };
}

export default async function handler(req, res) {
  if (req.method !== "POST") {
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }

  try {
    const body = typeof req.body === "string" ? JSON.parse(req.body) : (req.body || {});
    const amount = Number(body.amount || 0);
    const customer = body.customer || {};

    if (!amount || amount <= 0) {
      return res.status(400).json({ ok: false, error: "Valor (amount) inválido." });
    }

    const auth = await getAccessToken();
    if (!auth.ok) {
      return res.status(401).json({ ok: false, hasToken: false, tokenError: auth.error });
    }

    let item = null;
    let matchInfo = null;

    if (body.offerId) {
      item = { offerId: body.offerId, quantity: Number(body.quantity || 1), offerType: "main" };
    } else {
      const resolved = await resolveSingleOffer(auth.token, amount);
      if (!resolved.ok) {
        return res.status(400).json({
          ok: false,
          hasToken: true,
          ...resolved
        });
      }
      item = resolved.item;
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
      items: [item]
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
        items: [item],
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
      items: [item],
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
