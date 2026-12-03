// SPDX-License-Identifier: Apache-2.0
export const meta = {
  id: "release-summary",
  width: 1200,
  height: 675,
  fields: ["version", "item1", "item2", "item3"],
};

export default function ReleaseSummary({ fields, brand }) {
  const items = [fields.item1, fields.item2, fields.item3].filter(Boolean);
  return (
    <div
      style={{
        width: "100%",
        height: "100%",
        boxSizing: "border-box",
        display: "flex",
        flexDirection: "column",
        padding: 72,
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
          fontSize: 72,
        }}
      >
        {brand.logo ? (
          <img src={brand.logo} alt="" width={72} height={72} style={{ objectFit: "contain" }} />
        ) : (
          <div style={{ display: "flex", color: brand.colors.accent }}>&gt;</div>
        )}
        <div style={{ display: "block", lineClamp: 1, marginLeft: 28 }}>{fields.version ?? ""}</div>
      </div>
      <div style={{ display: "flex", flexDirection: "column", width: "100%", marginTop: 48 }}>
        {items.map((item) => (
          <div
            style={{
              display: "block",
              width: "100%",
              lineClamp: 2,
              wordBreak: "break-word",
              marginTop: 24,
              fontSize: 40,
              lineHeight: 1.3,
            }}
          >
            {item}
          </div>
        ))}
      </div>
    </div>
  );
}
