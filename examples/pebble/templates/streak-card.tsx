// SPDX-License-Identifier: Apache-2.0
// A custom image template for Pebble. A template exports `meta` and a default function that
// returns JSX; it cannot import modules or load anything from the network.
export const meta = {
  id: "streak-card",
  width: 1080,
  height: 1080,
  fields: ["title", "summary", "version", "app"],
};

// One dot per day of a week-long streak, brightest today.
function dot(brand, opacity) {
  return (
    <div
      style={{
        display: "flex",
        width: 56,
        height: 56,
        marginRight: 20,
        borderRadius: 28,
        backgroundColor: brand.colors.accent,
        opacity,
      }}
    />
  );
}

export default function StreakCard({ fields, brand }) {
  return (
    <div
      style={{
        width: "100%",
        height: "100%",
        boxSizing: "border-box",
        display: "flex",
        flexDirection: "column",
        justifyContent: "space-between",
        padding: 88,
        backgroundColor: brand.colors.ink,
        color: brand.colors.paper,
        fontFamily: brand.fonts.body,
      }}
    >
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
        <div style={{ display: "flex", fontFamily: brand.fonts.heading, fontSize: 40 }}>
          {fields.app ?? ""}
        </div>
        <div style={{ display: "flex", fontSize: 32, opacity: 0.7 }}>{fields.version ?? ""}</div>
      </div>
      <div style={{ display: "flex", flexDirection: "column", width: "100%" }}>
        <div
          style={{
            display: "block",
            width: "100%",
            lineClamp: 4,
            fontFamily: brand.fonts.heading,
            fontWeight: 700,
            fontSize: 76,
            lineHeight: 1.15,
          }}
        >
          {fields.title ?? ""}
        </div>
        <div
          style={{
            display: "block",
            width: "100%",
            lineClamp: 4,
            marginTop: 28,
            fontSize: 36,
            lineHeight: 1.4,
            opacity: 0.85,
          }}
        >
          {fields.summary ?? ""}
        </div>
      </div>
      <div style={{ display: "flex" }}>
        {dot(brand, 0.3)}
        {dot(brand, 0.4)}
        {dot(brand, 0.5)}
        {dot(brand, 0.6)}
        {dot(brand, 0.7)}
        {dot(brand, 0.85)}
        {dot(brand, 1)}
      </div>
    </div>
  );
}
