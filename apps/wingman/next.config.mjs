/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  serverExternalPackages: ["@prisma/client", ".prisma/client"],
  experimental: {
    serverActions: { bodySizeLimit: "25mb" }, // KakaoTalk .txt exports can be large
  },
};
export default nextConfig;
