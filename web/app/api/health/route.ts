export function GET() {
  return Response.json({ status: "ok", service: "kalki-web" }, {
    headers: { "Cache-Control": "no-store" },
  });
}
