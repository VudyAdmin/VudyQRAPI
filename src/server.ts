/**
 * Servidor HTTP para integrar el lector QR con la API de Vudy.
 *
 * Responsabilidades:
 * - Validar solicitudes recibidas desde el frontend.
 * - Mantener la API key exclusivamente en el backend.
 * - Crear solicitudes de pago y consultar su estado.
 * - Aplicar timeout a las llamadas HTTP externas.
 *
 * La respuesta de estado no sustituye una confirmación de pago autenticada
 * para operaciones financieras definitivas.
 */
import "dotenv/config";
import express from "express";
import cors from "cors";
import helmet from "helmet";
import { z } from "zod";
// Configuración del servidor y de la conexión con Vudy mediante variables de entorno.
const app = express(),
  PORT = Number(process.env.PORT || 3000),
  BASE = (process.env.VUDY_BASE_URL || "https://api.vudy.app").replace(
    /\/$/,
    "",
  ),
  KEY = process.env.VUDY_API_KEY || "",
  PROFILE = process.env.VUDY_PROFILE_ID || "",
  TEAM = process.env.VUDY_TEAM_ID || "",
  TIMEOUT = Number(process.env.VUDY_TIMEOUT_MS || 15000);
// Middleware de seguridad, CORS y lectura de cuerpos JSON.
app.use(helmet({ crossOriginResourcePolicy: false }));
app.use(
  cors({ origin: process.env.FRONTEND_ORIGIN || "http://localhost:4200" }),
);
app.use(express.json());
/** Esquema de validación del importe, moneda, dirección de destino y nota. */
const schema = z.object({
  amount: z.number().positive(),
  currency: z.string().min(3).max(12),
  targetAddress: z.string().regex(/^0x[a-fA-F0-9]{40}$/),
  note: z.string().max(250).optional(),
});
/** Construye las cabeceras de autenticación enviadas a Vudy. */
function headers() {
  const h: any = {
    "Content-Type": "application/json",
    Accept: "application/json",
    "x-api-key": KEY,
  };
  if (PROFILE) h["x-profile-id"] = PROFILE;
  if (TEAM) h["x-team-id"] = TEAM;
  return h;
}
/** Ejecuta una solicitud HTTP a Vudy y devuelve código de estado y respuesta. */
async function vudy(path: string, opt: RequestInit) {
  if (!KEY) throw new Error("VUDY_API_KEY no configurada");
  const c = new AbortController(),
    t = setTimeout(() => c.abort(), TIMEOUT);
  try {
    const url = BASE + path;
    console.log("\n[VUDY]", opt.method || "GET", url, opt.body || "");
    const r = await fetch(url, {
      ...opt,
      headers: { ...headers(), ...(opt.headers || {}) },
      signal: c.signal,
    });
    const raw = await r.text();
    let b: any;
    try {
      b = JSON.parse(raw);
    } catch {
      b = raw;
    }
    console.log("[VUDY] HTTP", r.status, JSON.stringify(b, null, 2));
    return { status: r.status, body: b };
  } finally {
    clearTimeout(t);
  }
}
/** Endpoint de salud del backend. */
app.get("/api/health", (_, res) => res.json({ success: true }));
/** Valida los datos y crea una solicitud de pago en Vudy. */
app.post("/api/vudy/request", async (req, res) => {
  const p = schema.safeParse(req.body);
  if (!p.success)
    return res
      .status(400)
      .json({
        success: false,
        error: { message: "Payload inválido", details: p.error.flatten() },
      });
  try {
    const x = await vudy("/channel/vudy/request/create", {
      method: "POST",
      body: JSON.stringify({
        amount: p.data.amount,
        channelParams: {
          currencyToken: p.data.currency.toUpperCase(),
          targetAddress: p.data.targetAddress,
          note: p.data.note || "QR Mobile Payment",
        },
      }),
    });
    res.status(x.status).json(x.body);
  } catch (e: any) {
    res
      .status(502)
      .json({ success: false, error: { message: e.message || "Error Vudy" } });
  }
});
/** Extrae estados de pago de respuestas anidadas de la API. */
function statuses(v: any, out: string[] = []) {
  if (typeof v === "string") {
    out.push(v.toUpperCase());
    return out;
  }
  if (Array.isArray(v)) {
    v.forEach((x) => statuses(x, out));
    return out;
  }
  if (v && typeof v === "object")
    for (const [k, x] of Object.entries(v)) {
      if (/status|state|result/i.test(k)) statuses(x, out);
      else if (x && typeof x === "object") statuses(x, out);
    }
  return out;
}
/** Consulta una solicitud y calcula si su estado indica pago completado. */
app.get("/api/vudy/request/:id", async (req, res) => {
  try {
    const x = await vudy(
      "/channel/vudy/request/" + encodeURIComponent(req.params.id),
      { method: "GET" },
    );
    const ss = statuses(x.body),
      paid = ss.some((s) =>
        [
          "PAID",
          "COMPLETED",
          "COMPLETE",
          "SUCCESS",
          "SUCCESSFUL",
          "SUCCEEDED",
          "FINISHED",
        ].includes(s),
      );
    res
      .status(x.status)
      .json({
        success: x.status >= 200 && x.status < 300,
        paid,
        status: ss[0] || "UNKNOWN",
        raw: x.body,
      });
  } catch (e: any) {
    res
      .status(502)
      .json({
        success: false,
        paid: false,
        status: "ERROR",
        error: { message: e.message },
      });
  }
});
// Inicia el servidor HTTP en el puerto configurado.
app.listen(PORT, () =>
  console.log(`VUDY QR MOBILE BACKEND http://localhost:${PORT} | ${BASE}`),
);
