/** @type {import('next').NextConfig} */
const nextConfig = {
  images: {
    unoptimized: true,
  },
  experimental: {
    // Allow photo-sized base64 payloads through server actions (HEIC fallback path).
    // In Next 16 this option lives under `experimental`; a top-level key is ignored.
    serverActions: {
      bodySizeLimit: "15mb",
    },
  },
}

export default nextConfig
