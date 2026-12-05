// SPDX-License-Identifier: Apache-2.0
// The last frame of a short clip: where to get the new version.
// Lays itself out for the size it is drawn at: vertical (9:16) and square.
export const meta = {
  id: "clip-outro",
  width: 1080,
  height: 1920,
  fields: ["app", "version", "cta", "site"],
  responsive: true,
};

export default function ClipOutro({ fields, brand, width, height }) {
  const unit = Math.min(width, height) / 1080;
  return (
    <div
      style={{
        width: "100%",
        height: "100%",
        boxSizing: "border-box",
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        justifyContent: "center",
        padding: 96 * unit,
        // Paper on ink is the pair the brand keeps readable; the accent only draws a rule.
        backgroundColor: brand.colors.ink,
        color: brand.colors.paper,
        borderBottom: `${24 * unit}px solid ${brand.colors.accent}`,
        fontFamily: brand.fonts.body,
        textAlign: "center",
      }}
    >
      {brand.logo ? (
        <img
          src={brand.logo}
          alt=""
          style={{
            height: 160 * unit,
            maxWidth: width - 192 * unit,
            marginBottom: 56 * unit,
            objectFit: "contain",
          }}
        />
      ) : null}
      <div
        data-field="cta"
        style={{
          display: "block",
          lineClamp: 3,
          fontSize: 96 * unit,
          lineHeight: 1.1,
          fontWeight: 700,
          fontFamily: brand.fonts.heading,
        }}
      >
        {fields.cta || `Get ${fields.app} ${fields.version}`}
      </div>
      {fields.site ? (
        <div
          data-field="site"
          style={{ display: "flex", marginTop: 56 * unit, fontSize: 48 * unit }}
        >
          {fields.site}
        </div>
      ) : null}
    </div>
  );
}
