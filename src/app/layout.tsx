import type { Metadata, Viewport } from "next";
import "./globals.css";

export const viewport: Viewport = {
  themeColor: "#000000",
};

export const metadata: Metadata = {
  title: "BARBERTHEUS — Plataforma SaaS para Barberías de Alto Nivel",
  description:
    "Sistema multi-tenant para barberías: agenda 24/7 sin login, CRM de clientes, ranking y calificación de barberos, control de disponibilidad y administración SaaS.",
  manifest: "/manifest.webmanifest",
  appleWebApp: {
    capable: true,
    statusBarStyle: "black-translucent",
    title: "BARBERTHEUS",
  },
  icons: {
    icon: [
      { url: "/favicon.ico", type: "image/x-icon" },
      { url: "/icons/brand/favicon/favicon-16.png", sizes: "16x16", type: "image/png" },
      { url: "/icons/brand/favicon/favicon-32.png", sizes: "32x32", type: "image/png" },
      { url: "/icons/brand/favicon/favicon-48.png", sizes: "48x48", type: "image/png" },
    ],
    apple: [
      { url: "/icons/brand/ios/apple-touch-icon.png", sizes: "180x180" },
      { url: "/icons/brand/ios/iPhone-120.png", sizes: "120x120" },
      { url: "/icons/brand/ios/iPad-152.png", sizes: "152x152" },
      { url: "/icons/brand/ios/iPad-Pro-167.png", sizes: "167x167" },
    ],
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="es">
      <body className="font-sans min-h-screen bg-black text-[#f5f5f7] antialiased selection:bg-[#d4b06a]/30 selection:text-[#f5f5f7]">
        {children}
      </body>
    </html>
  );
}
