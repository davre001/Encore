import type { Metadata, Viewport } from "next";
import { Inter, Geist_Mono, Archivo } from "next/font/google";
import { AuthProvider } from "@/context/AuthContext";
import Layout from "@/layout/Layout";
import "@/styles/index.css";
import "@/styles/navbar.css";
import "@/styles/landing.css";
import "@/styles/editor.css";
import "@/styles/studio.css";
import "@/styles/cutroom.css";
import "@/styles/analytics.css";
import "@/styles/settings.css";
import "@/styles/profile.css";
import "@/styles/home.css";
import "@/styles/history.css";
import "@/styles/admin.css";
import "@/styles/motion.css";
import "@/styles/app-theme.css";

const inter = Inter({
  subsets: ["latin"],
  variable: "--font-inter",
  display: "swap",
});

const geistMono = Geist_Mono({
  subsets: ["latin"],
  variable: "--font-geist-mono",
  display: "swap",
});

/* Hero display face — extended wide bold neo-grotesque for the landing headline. */
const archivo = Archivo({
  subsets: ["latin"],
  axes: ["wdth"],
  variable: "--font-display-hero",
  display: "swap",
});

export const metadata: Metadata = {
  applicationName: "Encore",
  title: "Encore: the second take that lands",
  description:
    "Upload a long video. Approve the moments. Encore captions, posts, and comes back when a clip flops.",
};

export const viewport: Viewport = {
  themeColor: "#000000",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html
      lang="en"
      className={`dark ${inter.variable} ${geistMono.variable} ${archivo.variable}`}
      style={{ backgroundColor: "#000000", colorScheme: "dark" }}
    >
      <body style={{ backgroundColor: "#000000", color: "#ffffff", margin: 0 }}>
        <AuthProvider>
          <Layout>{children}</Layout>
        </AuthProvider>
      </body>
    </html>
  );
}
