/** @type {import('next').NextConfig} */
const nextConfig = {
  // Saída standalone para imagem Docker enxuta de produção.
  output: 'standalone',
  images: {
    // Capas de produto podem vir de storage externo (S3/R2) via HTTPS.
    remotePatterns: [{ protocol: 'https', hostname: '**' }],
  },
};

export default nextConfig;
