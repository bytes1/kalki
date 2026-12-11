import { ImageResponse } from "next/og";

export const size = { width: 64, height: 64 };
export const contentType = "image/png";

export default function Icon() {
  return new ImageResponse(
    <div
      style={{
        width: "100%", height: "100%", display: "flex", position: "relative",
        borderRadius: 13, background: "#172941", border: "2px solid #a4caff",
      }}
    >
      <div style={{ position: "absolute", width: 34, height: 6, left: 10, top: 28, background: "#a4caff", borderRadius: 2, transform: "rotate(-65deg)" }} />
      <div style={{ position: "absolute", width: 26, height: 6, left: 24, top: 20, background: "#a4caff", borderRadius: 2, transform: "rotate(-38deg)" }} />
      <div style={{ position: "absolute", width: 24, height: 6, left: 26, top: 38, background: "#a4caff", borderRadius: 2, transform: "rotate(41deg)" }} />
    </div>,
    size,
  );
}
