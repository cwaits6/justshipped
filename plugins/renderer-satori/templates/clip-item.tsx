// SPDX-License-Identifier: Apache-2.0
// One item of a short clip: its place in the list, its title and a supporting line.
// Lays itself out for the size it is drawn at: vertical (9:16) and square.
export const meta = {
  id: "clip-item",
  width: 1080,
  height: 1920,
  fields: ["title", "summary", "position", "app"],
  responsive: true,
};

export default function ClipItem({ fields, brand, width, height }) {
  const unit = Math.min(width, height) / 1080;
  const tall = height > width * 1.2;
  return (
    <div
      style={{
        width: "100%",
        height: "100%",
        boxSizing: "border-box",
        display: "flex",
        flexDirection: "column",
        justifyContent: "center",
        padding: 96 * unit,
        backgroundColor: brand.colors.ink,
        color: brand.colors.paper,
        fontFamily: brand.fonts.body,
      }}
    >
      <div
        style={{
          display: "flex",
          width: 160 * unit,
          height: 12 * unit,
          marginBottom: 56 * unit,
          borderRadius: 999,
          backgroundColor: brand.colors.accent,
        }}
      />
      {fields.position ? (
        <div
          data-field="position"
          style={{
            display: "flex",
            marginBottom: 32 * unit,
            fontSize: 44 * unit,
            color: brand.colors.accent,
            fontFamily: brand.fonts.heading,
          }}
        >
          {fields.position}
        </div>
      ) : null}
      <div
        data-field="title"
        style={{
          display: "block",
          lineClamp: tall ? 4 : 3,
          fontSize: (tall ? 104 : 88) * unit,
          lineHeight: 1.08,
          fontWeight: 700,
          fontFamily: brand.fonts.heading,
        }}
      >
        {fields.title}
      </div>
      {fields.summary ? (
        <div
          data-field="summary"
          style={{
            display: "block",
            lineClamp: tall ? 6 : 3,
            marginTop: 48 * unit,
            fontSize: (tall ? 52 : 44) * unit,
            lineHeight: 1.3,
            opacity: 0.85,
          }}
        >
          {fields.summary}
        </div>
      ) : null}
      {fields.app ? (
        <div
          data-field="app"
          style={{
            display: "flex",
            marginTop: 72 * unit,
            fontSize: 36 * unit,
            opacity: 0.7,
            fontFamily: brand.fonts.heading,
          }}
        >
          {fields.app}
        </div>
      ) : null}
    </div>
  );
}
