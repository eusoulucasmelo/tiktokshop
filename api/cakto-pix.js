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

function findExactCombination(pool, targetCents, maxItems = 5) {
  // Cada oferta representa (caktoPrice + 0.99) no site
  const candidates = pool
    .map((o) => ({
      id: o.id,
      name: o.name,
      caktoCents: Math.round(Number(o.price || 0) * 100),
      siteCents: Math.round((Number(o.price || 0) + CAKTO_FEE) * 100)
    }))
    .filter((c) => c.siteCents > 0)
    .sort((a, b) => b.siteCents - a.siteCents);

  // Deduplica ofertas com mesmo valor no site para busca rapida
  const uniqueBySitePrice = [];
  const seen = new Set();
  for (const c of candidates) {
    if (!seen.has(c.siteCents)) {
      seen.add(c.siteCents);
      uniqueBySitePrice.push(c);
    }
  }

  let bestCombo = null;

  function dfs(startIdx, remainingCents, current) {
    if (Math.abs(remainingCents) <= 2) {
      bestCombo = [...current];
      return true;
    }
    if (remainingCents < 0 || current.length >= maxItems) {
      return false;
    }
    for (let i = startIdx; i < uniqueBySitePrice.length; i++) {
      const item = uniqueBySitePrice[i];
      if (item.siteCents <= remainingCents + 2) {
        current.push(item);
        if (dfs(i, remainingCents - item.siteCents, current)) return true;
        current.pop();
      }
    }
    return false;
  }

  dfs(0, targetCents, []);
  return bestCombo;
}

async function resolveOfferSelection(token, targetSiteAmount) {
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

  const combo = findExactCombination(pool, targetCents, 6);
  if (combo && combo.length) {
    // Agrupa ofertas iguais somando quantity
    const grouped = new Map();
    for (const c of combo) {
      if (!grouped.has(c.id)) {
        grouped.set(c.id, { offerId: c.id, quantity: 0, name: c.name, sitePrice: c.siteCents / 100 });
      }
      grouped.get(c.id).quantity += 1;
    }

    const items = Array.from(grouped.values()).map((g, idx) => ({
      offerId: g.offerId,
      quantity: g.quantity,
      offerType: idx === 0 ? "main" : "bump"
    }));

    return {
      ok: true,
      items,
      breakdown: Array.from(grouped.values())
    };
  }

  return {
    ok: false,
    error: `Nenhuma combinacao de ofertas na Cakto bate com R$ ${targetSiteAmount.toFixed(2)}.`,
    requestedSiteAmount: targetSiteAmount,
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

    let items = null;
    let matchInfo = null;

    if (body.offerId) {
      items = [{ offerId: body.offerId, quantity: Number(body.quantity || 1), offerType: "main" }];
    } else {
      const resolved = await resolveOfferSelection(auth.token, amount);
      if (!resolved.ok) {
        return res.status(400).json({
          ok: false,
          hasToken: true,
          ...resolved
        });
      }
      items = resolved.items;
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
      items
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
        items,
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
      items,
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
