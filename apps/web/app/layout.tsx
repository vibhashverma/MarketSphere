import "./globals.css";
import type { ReactNode } from "react";
import { Providers } from "@/components/Providers";
import { Header } from "@/components/Header";

export const metadata = { title: "MarketSphere", description: "Multi-vendor marketplace" };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body className="min-h-screen bg-slate-50 text-slate-900 antialiased">
        <Providers>
          <Header />
          <main id="main" className="mx-auto max-w-7xl px-4 py-8">{children}</main>
          <footer className="mx-auto max-w-7xl px-4 pb-10 text-xs text-slate-500">
            MarketSphere is an educational project. Payments, shipping and email are sandbox mocks; all data is synthetic.
          </footer>
        </Providers>
      </body>
    </html>
  );
}
