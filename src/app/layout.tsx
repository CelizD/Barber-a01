import type { Metadata } from "next";
import { Cormorant_Garamond, Plus_Jakarta_Sans } from "next/font/google";
import "./globals.css";

const cormorant = Cormorant_Garamond({
  subsets: ["latin"],
  weight: ["500", "600", "700"],
  variable: "--font-cormorant",
  display: "swap",
});

const jakarta = Plus_Jakarta_Sans({
  subsets: ["latin"],
  weight: ["400", "500", "600", "700"],
  variable: "--font-jakarta",
  display: "swap",
});

export const metadata: Metadata = {
  title: "Vorantheus Barber — Plataforma SaaS para Barberías de Alto Nivel",
  description:
    "Sistema multi-tenant para barberías: agenda 24/7 sin login, CRM de clientes, ranking y calificación de barberos, control de disponibilidad y administración SaaS.",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="es" className={`${cormorant.variable} ${jakarta.variable}`}>
      <body className="font-sans min-h-screen bg-[#09090b] text-[#f4f1ea] antialiased">
        {children}
      </body>
    </html>
  );
}
