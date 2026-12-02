// SPDX-License-Identifier: Apache-2.0
export const meta = {
  id: "feature-card",
  width: 1080,
  height: 1080,
  fields: ["title", "summary", "version", "app"],
};

// Long titles step down in size, then clamp, so nothing runs off the card.
function titleSize(title) {
  const length = [...title].length;
  if (length <= 40) return 84;
  if (length <= 90) return 64;
  return 48;
}

export default function FeatureCard({ fields, brand }) {
  const title = fields.title ?? "";
  return (
    <div
      style={{
        width: "100%",
        height: "100%",
        boxSizing: "border-box",
        display: "flex",
        flexDirection: "column",
        justifyContent: "space-between",
        padding: 80,
        overflow: "hidden",
        backgroundColor: brand.colors.ink,
        color: brand.colors.paper,
        fontFamily: brand.fonts.body,
      }}
    >
      <div
        style={{
          display: "flex",
          alignItems: "center",
          fontFamily: brand.fonts.heading,
          fontWeight: 700,
          fontSize: 36,
        }}
      >
        {brand.logo ? (
          <img src={brand.logo} alt="" width={56} height={56} style={{ objectFit: "contain" }} />
        ) : (
          <div style={{ display: "flex", color: brand.colors.accent }}>&gt;</div>
        )}
        <div style={{ display: "flex", marginLeft: 20 }}>{fields.app ?? ""}</div>
      </div>
      <div style={{ display: "flex", flexDirection: "column", width: "100%" }}>
        <div
          style={{
            display: "block",
            width: "100%",
            lineClamp: 5,
            wordBreak: "break-word",
            fontFamily: brand.fonts.heading,
            fontWeight: 700,
            fontSize: titleSize(title),
            lineHeight: 1.15,
          }}
        >
          {title}
        </div>
        <div
          style={{
            display: "block",
            width: "100%",
            lineClamp: 4,
            wordBreak: "break-word",
            marginTop: 32,
            fontSize: 36,
            lineHeight: 1.4,
            opacity: 0.8,
          }}
        >
          {fields.summary ?? ""}
        </div>
      </div>
      <div style={{ display: "flex", fontFamily: brand.fonts.heading, fontSize: 32, opacity: 0.8 }}>
        {fields.version ?? ""}
      </div>
    </div>
  );
}
