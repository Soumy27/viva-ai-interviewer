import { ImageResponse } from "next/og";

// PNG copy of icon.svg for Safari, iOS home screens and anywhere SVG icons are ignored.
export const size = { width: 180, height: 180 };
export const contentType = "image/png";

const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path d="M20.5 12a8.5 8.5 0 1 1-3.1-6.57" fill="none" stroke="#ffffff" stroke-width="2.4" stroke-linecap="round"/><path d="M8 10.5v3M11 8.5v7M14 10v4M17 11.25v1.5" stroke="#ff3d8b" stroke-width="2.4" stroke-linecap="round"/></svg>`;

export default function AppleIcon() {
  return new ImageResponse(
    (
      <div style={{ width: "100%", height: "100%", display: "flex", alignItems: "center", justifyContent: "center", background: "#0f1b3d" }}>
        <img width={132} height={132} alt="" src={`data:image/svg+xml;utf8,${encodeURIComponent(svg)}`} />
      </div>
    ),
    size,
  );
}
