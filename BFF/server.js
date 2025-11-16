
import express, { json } from "express";
import { randomBytes, createHash } from "crypto";
import axios from "axios";
import cookieParser from "cookie-parser";
import { stringify } from "qs";
import cors from "cors";
import dotenv from "dotenv";







dotenv.config();

const app = express();
app.use(cookieParser());
app.use(json());
app.use(
  cors({
    origin: "http://localhost:5173",
    credentials: true,
  })
);

const REDIRECT_URI = process.env.REDIRECT_URI;
const SN_INSTANCE = process.env.SN_INSTANCE;
const CLIENT_ID = process.env.CLIENT_ID;
const CLIENT_SECRET = process.env.CLIENT_SECRET;
const AUTH_ENDPOINT = `${SN_INSTANCE}/oauth_auth.do`;
const TOKEN_ENDPOINT = `${SN_INSTANCE}/oauth_token.do`;

const tokenStore = new Map(); // Temporary session store

// Utility: Base64 URL
function base64url(buf) {
  return buf.toString("base64").replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
}

// Login: Redirect to ServiceNow OAuth
app.get("/auth/login", (req, res) => {
  const verifier = base64url(randomBytes(32));
  const challenge = base64url(createHash("sha256").update(verifier).digest());
  const state = base64url(randomBytes(16));
  const sid = base64url(randomBytes(24));

  tokenStore.set(sid, { verifier, state, expiresAt: Date.now() + 15 * 60 * 1000 });

  res.cookie("sid", sid, { httpOnly: true, secure: false, sameSite: "lax", maxAge: 15 * 60 * 1000 });

  const params = new URLSearchParams({
    response_type: "code",
    client_id: CLIENT_ID,
    redirect_uri: REDIRECT_URI,
    code_challenge: challenge,
    code_challenge_method: "S256",
    state,
  });

  res.redirect(`${AUTH_ENDPOINT}?${params.toString()}`);
});

// OAuth callback: Exchange code for access token
app.get("/auth/callback", async (req, res) => {
  const { code, state } = req.query;
  const sid = req.cookies.sid;
  const session = tokenStore.get(sid);
  if (!session) return res.status(400).send("Invalid session");
  if (session.state !== state) return res.status(400).send("State mismatch");

  try {
    const data = {
      grant_type: "authorization_code",
      code,
      redirect_uri: REDIRECT_URI,
      client_id: CLIENT_ID,
      code_verifier: session.verifier,
      client_secret: CLIENT_SECRET,
    };

    const resp = await axios.post(TOKEN_ENDPOINT, stringify(data), {
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
    });

    tokenStore.set(sid, { ...session, ...resp.data });
    res.redirect("http://localhost:5173/");
  } catch (err) {
    console.error("Token exchange failed:", err.response?.data || err.message);
    res.status(500).send("OAuth token exchange failed");
  }
});

// Auth status
app.get("/auth/status", (req, res) => {
  const sid = req.cookies.sid;
  const session = tokenStore.get(sid);
  if (!session?.access_token) return res.json({ authenticated: false });
  res.json({ authenticated: true });
});

// Logout
app.get("/auth/logout", (req, res) => {
  const sid = req.cookies.sid;
  tokenStore.delete(sid);
  res.clearCookie("sid");
  res.json({ ok: true });
});

// Helper: Get Authorization Header
function authHeader(req) {
  const sid = req.cookies.sid;
  const session = tokenStore.get(sid);
  if (!session?.access_token) throw new Error("Not authenticated");
  return { Authorization: `Bearer ${session.access_token}` };
}

// READ: Get all incidents
app.get("/api/incidents", async (req, res) => {
  try {
    const headers = authHeader(req);
    const r = await axios.get(`${SN_INSTANCE}/api/now/table/incident?sysparm_display_value=true&sysparm_limit=50`, { headers });
    res.json(r.data);
  } catch (e) {
    console.error("Fetch failed:", e.response?.data || e.message);
    res.status(e.response?.status || 500).send("Failed to fetch incidents");
  }
});

// CREATE: New incident
app.post("/api/incidents", async (req, res) => {
  try {
    const headers = authHeader(req);
    const { short_description, impact = "3", urgency = "3" } = req.body;

    const r = await axios.post(`${SN_INSTANCE}/api/now/table/incident`, { short_description, impact, urgency }, { headers });
    res.json({ message: "Incident created", result: r.data.result });
  } catch (e) {
    console.error("Create failed:", e.response?.data || e.message);
    res.status(e.response?.status || 500).send("Failed to create incident");
  }
});

// UPDATE: Existing incident
app.put("/api/incidents/:sys_id", async (req, res) => {
  try {
    const headers = authHeader(req);
    const { sys_id } = req.params;
    const { short_description, impact, urgency } = req.body;

    const r = await axios.patch(`${SN_INSTANCE}/api/now/table/incident/${sys_id}`, { short_description, impact, urgency }, { headers });
    res.json({ message: "Incident updated", result: r.data.result });
  } catch (e) {
    console.error("Update failed:", e.response?.data || e.message);
    res.status(e.response?.status || 500).send("Failed to update incident");
  }
});

// DELETE: Incident
app.delete("/api/incidents/:sys_id", async (req, res) => {
  try {
    const headers = authHeader(req);
    const { sys_id } = req.params;
    await axios.delete(`${SN_INSTANCE}/api/now/table/incident/${sys_id}`, { headers });
    res.json({ message: "Incident deleted successfully" });
  } catch (e) {
    console.error("Delete failed:", e.response?.data || e.message);
    res.status(e.response?.status || 500).send("Failed to delete incident");
  }
});

// Start server
app.listen(3001, () => console.log("✅ Backend running on port 3001"));
