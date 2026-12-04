// SPDX-License-Identifier: Apache-2.0
// A custom image template for Pebble. A template exports `meta` and a default function that
// returns JSX; it cannot import modules or load anything from the network. It is drawn at each
// platform's size, which it gets as `width` and `height`, so it scales its type and spacing to
// the image and puts the week of dots beside the words on a wide one.
export const meta = {
  id: "streak-card",
  width: 1080,
  height: 1080,
  fields: ["title", "summary", "version", "app"],
  // Reads `width` and `height` and lays itself out for them: drawn at each platform's size.
  responsive: true,
};

// One dot per day of a week-long streak, brightest today.
function dot(brand, opacity, size) {
  return (
    <div
      style={{
        display: "flex",
        width: size,
        height: size,
        margin: size * 0.18,
        borderRadius: size,
        backgroundColor: brand.colors.accent,
        opacity,
      }}
    />
  );
}

function week(brand, size, column) {
  return (
    <div
      style={{ display: "flex", flexDirection: column ? "column" : "row", margin: -size * 0.18 }}
    >
      {[0.3, 0.4, 0.5, 0.6, 0.7, 0.85, 1].map((opacity) => dot(brand, opacity, size))}
    </div>
  );
}

export default function StreakCard({ fields, brand, width = 1080, height = 1080 }) {
  const wide = width / height >= 1.4;
  // A 1080 square is 1.
  const s = Math.sqrt(width * height) / 1080;
  const words = (
    <div style={{ display: "flex", flexDirection: "column", flex: wide ? 1 : undefined }}>
      <div
        style={{
          display: "block",
          width: "100%",
          lineClamp: wide ? 3 : 4,
          fontFamily: brand.fonts.heading,
          fontWeight: 700,
          fontSize: 84 * s,
          lineHeight: 1.1,
        }}
      >
        {fields.title ?? ""}
      </div>
      <div
        style={{
          display: "block",
          width: "100%",
          lineClamp: wide ? 3 : 4,
          marginTop: 28 * s,
          fontSize: (wide ? 30 : 36) * s,
          lineHeight: 1.4,
          opacity: 0.85,
        }}
      >
        {fields.summary ?? ""}
      </div>
    </div>
  );
  return (
    <div
      style={{
        width: "100%",
        height: "100%",
        boxSizing: "border-box",
        display: "flex",
        flexDirection: "column",
        justifyContent: "space-between",
        padding: 80 * s,
        overflow: "hidden",
        backgroundColor: brand.colors.ink,
        color: brand.colors.paper,
        fontFamily: brand.fonts.body,
      }}
    >
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
        <div style={{ display: "flex", fontFamily: brand.fonts.heading, fontSize: 40 * s }}>
          {fields.app ?? ""}
        </div>
        <div style={{ display: "flex", fontSize: 32 * s, opacity: 0.7 }}>
          {fields.version ?? ""}
        </div>
      </div>
      {wide ? (
        <div style={{ display: "flex", alignItems: "flex-end" }}>
          {words}
          <div style={{ display: "flex", marginLeft: 64 * s }}>{week(brand, 44 * s, false)}</div>
        </div>
      ) : (
        words
      )}
      {wide ? null : week(brand, 56 * s, false)}
    </div>
  );
}
