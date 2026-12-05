// SPDX-License-Identifier: Apache-2.0
// The first frame of a short clip: the app, the version and a headline, large and centered.
// Lays itself out for the size it is drawn at: vertical (9:16) and square.
export const meta = {
  id: "clip-title",
  width: 1080,
  height: 1920,
  fields: ["app", "version", "title"],
  responsive: true,
};

export default function ClipTitle({ fields, brand, width, height }) {
  const unit = Math.min(width, height) / 1080;
  // A logo much wider than it is tall is a wordmark: it already spells the app's name.
  const wordmark = Boolean(brand.logo) && (brand.logoAspect ?? 1) >= 1.6;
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
      <div style={{ display: "flex", alignItems: "center", marginBottom: 48 * unit }}>
        {brand.logo ? (
          <img
            src={brand.logo}
            alt=""
            style={{
              height: (wordmark ? 112 : 96) * unit,
              maxWidth: width - 192 * unit,
              marginRight: 32 * unit,
              objectFit: "contain",
            }}
          />
        ) : null}
        {wordmark ? null : (
          <div
            data-field="app"
            style={{
              display: "block",
              lineClamp: 1,
              fontSize: 56 * unit,
              fontWeight: 700,
              color: brand.colors.accent,
              fontFamily: brand.fonts.heading,
            }}
          >
            {fields.app}
          </div>
        )}
      </div>
      <div
        data-field="title"
        style={{
          display: "block",
          lineClamp: tall ? 4 : 3,
          fontSize: (tall ? 132 : 112) * unit,
          lineHeight: 1.05,
          fontWeight: 700,
          fontFamily: brand.fonts.heading,
        }}
      >
        {fields.title || "What's new"}
      </div>
      <div
        data-field="version"
        style={{
          display: "flex",
          marginTop: 56 * unit,
          alignSelf: "flex-start",
          padding: `${16 * unit}px ${32 * unit}px`,
          borderRadius: 999,
          border: `${4 * unit}px solid ${brand.colors.accent}`,
          fontSize: 48 * unit,
          fontFamily: brand.fonts.heading,
        }}
      >
        {fields.version}
      </div>
    </div>
  );
}
