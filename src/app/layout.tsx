import type { Metadata, Viewport } from "next";
import "./globals.css";

export const viewport: Viewport = {
  themeColor: "#000000",
};

export const metadata: Metadata = {
  title: "Vorantheus Barber — Plataforma SaaS para Barberías de Alto Nivel",
  description:
    "Sistema multi-tenant para barberías: agenda 24/7 sin login, CRM de clientes, ranking y calificación de barberos, control de disponibilidad y administración SaaS.",
  manifest: "/manifest.webmanifest",
  appleWebApp: {
    capable: true,
    statusBarStyle: "black-translucent",
    title: "Vorantheus",
  },
  icons: {
    icon: "/icon.svg",
    apple: "/icons/icon-192.png",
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
