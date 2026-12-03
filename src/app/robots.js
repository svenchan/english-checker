export default function robots() {
  return {
    rules: {
      userAgent: "*",
      allow: "/",
      disallow: ["/api/", "/teacher", "/login"]
    },
    host: "https://eisaku.app"
  };
}
