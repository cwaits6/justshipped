// SPDX-License-Identifier: Apache-2.0
export const meta = {
  id: "screenshot-frame",
  width: 1280,
  height: 800,
  fields: ["image", "caption"],
};

// `image` must be a data URL: the renderer refuses anything it would have to fetch.
export default function ScreenshotFrame({ fields, brand }) {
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
        padding: 56,
        overflow: "hidden",
        backgroundColor: brand.colors.ink,
        color: brand.colors.paper,
        fontFamily: brand.fonts.body,
      }}
    >
      <div
        style={{
          display: "flex",
          flex: 1,
          width: "100%",
          overflow: "hidden",
          borderRadius: 20,
          border: `4px solid ${brand.colors.accent}`,
        }}
      >
        {fields.image ? (
          <img
            src={fields.image}
            alt=""
            style={{ width: "100%", height: "100%", objectFit: "cover" }}
          />
        ) : null}
      </div>
      {fields.caption ? (
        <div style={{ display: "block", lineClamp: 1, marginTop: 28, fontSize: 32 }}>
          {fields.caption}
        </div>
      ) : null}
    </div>
  );
}
