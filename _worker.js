// Página privada de la propuesta Bajaj + Divoox (Windoce LLC).
// /media/<clave>  sirve videos y PDF desde el almacén, con soporte de rangos (para adelantar el video).
// /subir/...      subida por partes, protegida: solo entra quien tenga el token cuyo SHA-256 está abajo.
const HASH_SUBIDA = "afcd99f5b652e1693b3db6c5bcaff2d8cd1dee38071df851db407d0ff0934f1f";
const NOINDEX = { "X-Robots-Tag": "noindex, nofollow, noarchive" };

async function sha256(texto) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(texto));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function tipo(clave) {
  if (clave.endsWith(".mp4")) return "video/mp4";
  if (clave.endsWith(".pdf")) return "application/pdf";
  return "application/octet-stream";
}

async function servirArchivo(req, env, clave) {
  const opciones = req.method === "GET" ? { range: req.headers, onlyIf: req.headers } : {};
  const obj = req.method === "HEAD" ? await env.BUCKET.head(clave) : await env.BUCKET.get(clave, opciones);
  if (!obj) return new Response("No encontrado", { status: 404, headers: NOINDEX });

  const h = new Headers(NOINDEX);
  obj.writeHttpMetadata(h);
  h.set("Content-Type", tipo(clave));
  h.set("Accept-Ranges", "bytes");
  h.set("ETag", obj.httpEtag);
  h.set("Cache-Control", "public, max-age=86400");
  if (clave.endsWith(".pdf")) {
    const nombre = clave.split("/").pop();
    h.set("Content-Disposition", `inline; filename="${nombre}"`);
  }

  if (req.method === "HEAD") {
    h.set("Content-Length", String(obj.size));
    return new Response(null, { status: 200, headers: h });
  }
  if (!("body" in obj) || !obj.body) return new Response(null, { status: 304, headers: h });

  const r = obj.range;
  if (r && req.headers.has("range")) {
    const inicio = "offset" in r ? r.offset : "suffix" in r ? obj.size - r.suffix : 0;
    const largo = "length" in r ? r.length : "suffix" in r ? r.suffix : obj.size - inicio;
    h.set("Content-Range", `bytes ${inicio}-${inicio + largo - 1}/${obj.size}`);
    h.set("Content-Length", String(largo));
    return new Response(obj.body, { status: 206, headers: h });
  }
  h.set("Content-Length", String(obj.size));
  return new Response(obj.body, { status: 200, headers: h });
}

async function subir(req, env, url) {
  const token = req.headers.get("x-token-subida") || "";
  if ((await sha256(token)) !== HASH_SUBIDA) return Response.json({ ok: false, error: "no_autorizado" }, { status: 401 });
  const clave = url.searchParams.get("clave") || "";
  if (!/^media\/[a-z0-9._-]+$/.test(clave)) return Response.json({ ok: false, error: "clave_invalida" }, { status: 400 });
  const paso = url.pathname.split("/")[2];

  if (paso === "crear" && req.method === "POST") {
    const mp = await env.BUCKET.createMultipartUpload(clave, { httpMetadata: { contentType: tipo(clave) } });
    return Response.json({ ok: true, uploadId: mp.uploadId });
  }
  if (paso === "parte" && req.method === "PUT") {
    const mp = env.BUCKET.resumeMultipartUpload(clave, url.searchParams.get("uploadId"));
    const parte = await mp.uploadPart(Number(url.searchParams.get("n")), req.body);
    return Response.json({ ok: true, parte });
  }
  if (paso === "fin" && req.method === "POST") {
    const { uploadId, partes } = await req.json();
    const mp = env.BUCKET.resumeMultipartUpload(clave, uploadId);
    const obj = await mp.complete(partes);
    return Response.json({ ok: true, clave, tamano: obj.size });
  }
  return Response.json({ ok: false, error: "paso_invalido" }, { status: 400 });
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    try {
      if (url.pathname.startsWith("/subir/")) return await subir(req, env, url);
      if (url.pathname.startsWith("/media/")) {
        if (req.method !== "GET" && req.method !== "HEAD") return new Response(null, { status: 405 });
        return await servirArchivo(req, env, url.pathname.slice(1));
      }
      if (url.pathname === "/robots.txt") {
        return new Response("User-agent: *\nDisallow: /\n", { headers: { "Content-Type": "text/plain", ...NOINDEX } });
      }
      const res = await env.ASSETS.fetch(req);
      const h = new Headers(res.headers);
      for (const [k, v] of Object.entries(NOINDEX)) h.set(k, v);
      return new Response(res.body, { status: res.status, headers: h });
    } catch (e) {
      console.error("error", url.pathname, e && e.stack ? e.stack : String(e));
      return new Response("Error interno", { status: 500, headers: NOINDEX });
    }
  },
};
